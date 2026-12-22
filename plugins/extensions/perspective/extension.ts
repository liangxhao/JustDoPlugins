import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';

import { FILE_OPEN_METHOD_PREFIX } from '../../../shared/file-contracts';
import { registerHistoryDocument } from '../../../shared/native-history-document';
import { openWorkspaceFile, registerWorkspaceFileMethod } from '../../../shared/native-workspace-files';

const SERVER = 'perspective';
const fileExtensions = ['.csv', '.tsv', '.json', '.ndjson', '.jsonl', '.arrow', '.feather'];

export default {
  id: 'perspective-app',
  name: 'Perspective',
  register(api: OpenClawPluginApi) {
    registerWorkspaceFileMethod(api, `${FILE_OPEN_METHOD_PREFIX}${SERVER}`, async request => {
      const { ctx, receipt } = await openWorkspaceFile(api, request, SERVER, fileExtensions);
      await ctx.assertWorkspace();
      ctx.assertCurrent();
      return receipt;
    });
    registerHistoryDocument(api, SERVER);
  },
};
