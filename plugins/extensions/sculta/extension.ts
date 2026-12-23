import { extname } from 'node:path';

import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';

import { FILE_OPEN_METHOD_PREFIX } from '../../../shared/file-contracts';
import { registerHistoryDocument } from '../../../shared/native-history-document';
import { openWorkspaceFile, registerWorkspaceFileMethod } from '../../../shared/native-workspace-files';
import { MAX_MODEL_CODE_BYTES, MAX_MODEL_MESH_BYTES, MODEL_FILE_EXTENSIONS } from './model';

const SERVER = 'sculta';

export default {
  id: SERVER,
  name: 'Sculta',
  register(api: OpenClawPluginApi) {
    registerWorkspaceFileMethod(api, `${FILE_OPEN_METHOD_PREFIX}${SERVER}`, async request => {
      const { filePath } = request.params;
      const maxBytes = typeof filePath === 'string' && extname(filePath).toLowerCase() === '.sculta'
        ? MAX_MODEL_CODE_BYTES : MAX_MODEL_MESH_BYTES;
      const { ctx, receipt } = await openWorkspaceFile(api, request, SERVER, MODEL_FILE_EXTENSIONS, maxBytes);
      await ctx.assertWorkspace();
      ctx.assertCurrent();
      return receipt;
    });
    registerHistoryDocument(api, SERVER);
  },
};
