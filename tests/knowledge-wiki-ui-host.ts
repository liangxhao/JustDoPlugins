import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
import { z } from 'zod';

class KnowledgeTestBridge extends AppBridge {
  onOriginalOpen(method: 'ui/preview-resource' | 'ui/open-managed-file', handler: (params: Record<string, unknown>, signal: AbortSignal) => Promise<Record<string, unknown>>) {
    const record = z.record(z.string(), z.unknown());
    this.replaceRequestHandler(method, { params: record, result: record },
      (params, extra) => handler(params, extra.mcpReq.signal));
  }
}

const frame = document.querySelector<HTMLIFrameElement>('iframe')!;
let context: Record<string, unknown> = { theme: 'light', locale: 'zh-CN', displayMode: 'inline' };
const fixture = window as unknown as {
  initialized: boolean;
  calls: string[];
  resourceRequests: string[];
  modelContext: unknown;
  modelContexts: unknown[];
  modelContextMode: 'accept' | 'reject' | 'defer';
  respondModelContext: (accept: boolean) => void;
  discardModelContext: () => void;
  listAppTools: () => ReturnType<AppBridge['listTools']>;
  prepareContext: (args?: Record<string, unknown>) => ReturnType<AppBridge['callTool']>;
  updateContext: (changes: Record<string, unknown>) => void;
  sendResult: (result: unknown) => Promise<void>;
  messages: unknown[];
  organizationCalls: unknown[];
  messageMode: 'accept' | 'reject' | 'unknown' | 'defer';
  respondMessage: (accept: boolean) => void;
  previews: Record<string, unknown>[];
  previewMode: 'accept' | 'hold';
  cancelledPreviews: number;
  managedOpens: Record<string, unknown>[];
  managedOpenMode: 'accept' | 'reject' | 'unknown';
  downloads: unknown[];
  openedLinks: string[];
};
fixture.calls = [];
fixture.resourceRequests = [];
fixture.messages = []; fixture.organizationCalls = []; fixture.messageMode = 'accept';
fixture.modelContexts = []; fixture.modelContextMode = 'accept';
fixture.previews = []; fixture.previewMode = 'accept'; fixture.cancelledPreviews = 0;
fixture.managedOpens = []; fixture.managedOpenMode = 'accept';
fixture.downloads = []; fixture.openedLinks = [];
const options = new URLSearchParams(location.search);
const messagesEnabled = options.get('message') === '1';
const reflectContext = options.get('reflectContext') === '1';
const previewEnabled = options.get('preview') === '1';
const managedFileEnabled = options.get('managedFile') === '1';
if (reflectContext) context['openai/modelContext'] = null;
const bridge = new KnowledgeTestBridge(null, { name: 'Knowledge UI fixture', version: '1' }, {
  serverTools: {}, serverResources: {}, updateModelContext: { text: {} },
  experimental: {
    'ui/shared-header': { version: 1 },
    ...(reflectContext ? { 'openai/modelContext': {} } : {}),
    ...(previewEnabled ? { 'ui/preview-resource': { version: 1 } } : {}),
    ...(managedFileEnabled ? { 'ui/open-managed-file': { version: 1 } } : {}),
  },
  ...(messagesEnabled ? { message: { text: {} } } : {}),
}, { hostContext: context });
if (previewEnabled) bridge.onOriginalOpen('ui/preview-resource', async (params, signal) => {
  fixture.previews.push(params);
  if (fixture.previewMode === 'hold') {
    await new Promise<void>(resolve => signal.addEventListener('abort', () => {
      fixture.cancelledPreviews++;
      resolve();
    }, { once: true }));
  }
  return {};
});
if (managedFileEnabled) bridge.onOriginalOpen('ui/open-managed-file', async params => {
  fixture.managedOpens.push(params);
  if (fixture.managedOpenMode === 'unknown') throw new Error('Synthetic open result was lost.');
  return fixture.managedOpenMode === 'reject' ? { isError: true } : {};
});
bridge.oninitialized = () => { fixture.initialized = true; };
bridge.ondownloadfile = async params => { fixture.downloads.push(params); return {}; };
bridge.onopenlink = async params => { fixture.openedLinks.push(params.url); return {}; };
bridge.oncalltool = async params => {
  fixture.calls.push(params.name);
  if (params.name === 'organization_batch') fixture.organizationCalls.push(params.arguments);
  const response = await fetch('/tool', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
  });
  if (!response.ok) throw new Error('Fixture tool request failed.');
  return response.json();
};
bridge.onreadresource = async params => {
  fixture.resourceRequests.push(params.uri);
  const response = await fetch('/resource', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
  });
  if (!response.ok) throw new Error('Fixture resource request failed.');
  return response.json();
};
bridge.onupdatemodelcontext = async params => {
  fixture.modelContext = params;
  fixture.modelContexts.push(params);
  if (fixture.modelContextMode === 'reject') throw new Error('Synthetic context update rejected.');
  if (fixture.modelContextMode === 'defer') {
    await new Promise<void>((resolve, reject) => {
      fixture.respondModelContext = accepted => {
        if (accepted) resolve();
        else reject(new Error('Synthetic context update rejected.'));
      };
    });
  }
  if (reflectContext) {
    fixture.updateContext({
      'openai/modelContext': params.content?.length ? { ...params, updateId: crypto.randomUUID() } : null,
    });
  }
  return {};
};
if (messagesEnabled) bridge.onmessage = async params => {
  fixture.messages.push(params);
  if (fixture.messageMode === 'unknown') throw new Error('Synthetic message receipt lost.');
  if (fixture.messageMode === 'reject') return { isError: true };
  if (fixture.messageMode === 'defer') return new Promise(resolve => { fixture.respondMessage = accepted => resolve(accepted ? {} : { isError: true }); });
  return {};
};
fixture.updateContext = changes => { context = { ...context, ...changes }; bridge.setHostContext(context); };
fixture.discardModelContext = () => fixture.updateContext({ 'openai/modelContext': null });
fixture.listAppTools = () => bridge.listTools({});
fixture.prepareContext = (args = {}) => bridge.callTool({ name: 'prepare_context', arguments: args });
let sentInput = false;
fixture.sendResult = async result => {
  if (!sentInput) { await bridge.sendToolInput({ arguments: {} }); sentInput = true; }
  await bridge.sendToolResult(result as Parameters<typeof bridge.sendToolResult>[0]);
};
await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
frame.src = '/wrapper';
