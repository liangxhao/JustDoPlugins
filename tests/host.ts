import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
import { z } from 'zod';

import { HISTORY_DOCUMENT_METHOD, historyDocumentRequestSchema } from '../shared/history-document-contract';

const frame = document.querySelector<HTMLIFrameElement>('iframe')!;
const { openedFile, historyDocuments, ...hostContext } = await (await fetch('/context')).json();
const readOnly = hostContext['ui/view-read-only'] === true;
const mode = new URLSearchParams(window.location.search).get('liveEditor');
const liveEditor = mode === 'snapshot' ? { version: 1, preparation: 'snapshot' }
  : mode === 'unknown' ? { version: 2, preparation: 'snapshot' } : undefined;
const browserGet = (window as unknown as {
  testBrowserGet?: (url: string, authorizeOnly?: boolean) => Promise<{ contentType: string; bytes: number[] }>;
}).testBrowserGet;
const bridge = new AppBridge(
  null,
  { name: 'Offline test host', version: '1.0.0' },
  {
    serverTools: {},
    ...(readOnly ? {} : { serverResources: {} }),
    ...(readOnly || mode === 'missing-context' ? {} : { updateModelContext: { text: {} } }),
    downloadFile: {},
    experimental: { 'ui/shared-header': { version: 1 },
      ...(browserGet && !readOnly ? { 'ui/browser-get': { version: 1 } } : {}),
      ...(liveEditor ? { 'workspace/live-editor': liveEditor } : {}),
      ...(openedFile && !readOnly ? { 'ui/read-opened-file': { version: 1, ...openedFile } } : {}),
      ...(historyDocuments && readOnly ? { [HISTORY_DOCUMENT_METHOD]: { version: 1 } } : {}),
    },
  },
  {
    hostContext: {
      theme: 'light',
      locale: 'zh-CN',
      displayMode: 'inline',
      containerDimensions: { width: 1200, height: 700 },
      ...hostContext,
    },
  },
);
const fixture = window as unknown as {
  businessCalls: number;
  inspectionCalls: number;
  nativeToolAttempts: number;
  modelContextAttempts: number;
  fixtureGrants: { nativeTools: boolean; modelContext: boolean };
  appCapabilities: unknown;
};
fixture.businessCalls = 0;
fixture.inspectionCalls = 0;
fixture.nativeToolAttempts = 0;
fixture.modelContextAttempts = 0;
fixture.fixtureGrants = { nativeTools: !readOnly, modelContext: !readOnly };
bridge.oncalltool = async params => {
  fixture.nativeToolAttempts++;
  if (!fixture.fixtureGrants.nativeTools)
    return { isError: true, content: [{ type: 'text', text: 'Native App tool authority is unavailable.' }] };
  if (['inspect_analysis', 'list_visualizations', 'preview_spreadsheet_edit', 'inspect_spreadsheet'].includes(params.name)) fixture.inspectionCalls++;
  else fixture.businessCalls++;
  const response = await fetch('/tool', { method: 'POST', body: JSON.stringify(params) });
  return response.json();
};
bridge.onreadresource = async params => {
  if (readOnly) throw new Error('This fixture has no live resource access');
  const response = await fetch('/resource', { method: 'POST', body: JSON.stringify(params) });
  if (!response.ok) throw new Error('Unknown fixture file');
  return response.json();
};
if (browserGet && !readOnly) {
  bridge.setRequestHandler(
    z.object({ method: z.literal('ui/browser-get'), params: z.object({ url: z.string(), authorizeOnly: z.boolean().optional() }).strict() }),
    async ({ params }) => {
      const { contentType, bytes } = await browserGet(params.url, params.authorizeOnly);
      if (params.authorizeOnly) return { authorized: true };
      return { contentType, bytes: new Uint8Array(bytes) };
    },
  );
}
if (openedFile && !readOnly) {
  bridge.setRequestHandler(
    z.object({
      method: z.literal('ui/read-opened-file'),
      params: z.object({ offset: z.number().int().nonnegative(), length: z.number().int().positive() }).strict(),
    }),
    async ({ params }) => {
      const response = await fetch('/opened-file-chunk', { method: 'POST', body: JSON.stringify(params) });
      if (!response.ok) throw new Error('The opened file chunk could not be read.');
      if (response.headers.get('Content-Type') === 'application/json') return response.json();
      return { bytes: new Uint8Array(await response.arrayBuffer()) };
    },
  );
}
if (historyDocuments && readOnly) {
  bridge.setRequestHandler(
    z.object({ method: z.literal(HISTORY_DOCUMENT_METHOD), params: historyDocumentRequestSchema }),
    async ({ params }) => {
      const response = await fetch('/history-document', { method: 'POST', body: JSON.stringify(params) });
      if (!response.ok) throw new Error('The history result could not be read.');
      return response.json();
    },
  );
}
bridge.setRequestHandler(
  z.object({
    method: z.literal('openai/resources/write'),
    params: z.object({ uri: z.string(), ifMatch: z.string(), blob: z.string() }),
  }),
  async ({ params }) => {
    if (readOnly) throw new Error('This fixture has no file write access');
    fixture.businessCalls++;
    const response = await fetch('/write', { method: 'POST', body: JSON.stringify(params) });
    if (!response.ok) throw new Error('Source write result is unknown.');
    return response.json();
  },
);
bridge.onupdatemodelcontext = async params => {
  fixture.modelContextAttempts++;
  if (!fixture.fixtureGrants.modelContext)
    throw new Error('MCP App session runtime selection changed; reopen the App');
  (window as unknown as { context: unknown }).context = params;
  return {};
};
bridge.ondownloadfile = async params => {
  fixture.businessCalls++;
  (window as unknown as { download: unknown }).download = params;
  return {};
};
if (frame.hasAttribute('data-resize-app')) {
  bridge.onsizechange = ({ height }) => {
    if (typeof height === 'number') frame.style.height = `${Math.max(160, height)}px`;
  };
}
bridge.oninitialized = async () => {
  fixture.appCapabilities = bridge.getAppCapabilities();
  const result = await (await fetch('/initial')).json();
  await bridge.sendToolInput({ arguments: {} });
  await bridge.sendToolResult(result);
};
(window as unknown as { bridge: AppBridge }).bridge = bridge;
await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
frame.src = '/wrapper';
