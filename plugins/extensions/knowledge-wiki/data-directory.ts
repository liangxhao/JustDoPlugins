import { prepareAppDataDirectory } from '../../../shared/data-directory';

export function prepareKnowledgeDataDirectory(
  environment: Readonly<Record<string, string | undefined>> = process.env,
  assertCurrent?: () => void,
): Promise<string> {
  return prepareAppDataDirectory('knowledge-wiki', environment, assertCurrent);
}
