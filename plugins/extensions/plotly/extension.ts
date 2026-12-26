import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';

import { FILE_OPEN_METHOD_PREFIX } from '../../../shared/file-contracts';
import { registerHistoryDocument } from '../../../shared/native-history-document';
import { openWorkspaceFile, registerWorkspaceFileMethod } from '../../../shared/native-workspace-files';
import { PLOT_FILE_EXTENSIONS } from './file-types';

const SERVER = 'plotly';

export default {
  id: SERVER,
  name: 'Plotly',
  register(api: OpenClawPluginApi) {
    registerWorkspaceFileMethod(api, `${FILE_OPEN_METHOD_PREFIX}${SERVER}`, async request => {
      const { ctx, receipt } = await openWorkspaceFile(api, request, SERVER, PLOT_FILE_EXTENSIONS);
      await ctx.assertWorkspace();
      ctx.assertCurrent();
      return receipt;
    });
    registerHistoryDocument(api, SERVER);
  },
};
