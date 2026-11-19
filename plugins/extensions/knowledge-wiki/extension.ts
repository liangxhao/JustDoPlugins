import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { registerKnowledgeDownloadImport, registerKnowledgeSourceFile } from './native-import';

export default {
  id: 'knowledge-wiki-app',
  name: 'Knowledge Wiki',
  register(api: OpenClawPluginApi) {
    registerKnowledgeDownloadImport(api);
    registerKnowledgeSourceFile(api);
  },
};
