# Build a bibliography graph

1. **Collect entries.** Parse the requested bibliography or literature directory, retaining its paper titles, stable identifiers, and actual group memberships. Search for additional literature if requested, using authorized host tools. Reuse already collected lists and structured artifacts supported by the task. For long lists, use an authorized workspace parser or script and inspect counts plus exceptions. Keep the whole list out of model context.
2. **Prepare and archive.** Write a UTF-8 JSON file with the shape below in the authorized local workspace. Archive it via `knowledge_import_download` with its confirmed relative path, `mimeType: "application/json"`, a stable `operationId`, and `deduplicate: true`. Include the verified library ID when available. The Wiki App's file picker can also archive the prepared file. Use the exact archived source-version ID from import. The bibliography tool reads the JSON original directly.
3. **Preview and publish.** Call `knowledge_bibliography({ action: "preview", sourceVersionId, libraryId })`. Omit `libraryId` if it has yet to be resolved. Review the actual changes, duplicates, and omissions. Publish only with explicit one-off authorization covering this collection or confirmation of the exact preview. Use `knowledge_bibliography({ action: "publish", sourceVersionId, libraryId, expectedChangeSequence, manifestHash, operationId })` with the preview's library ID, sequence, hash, and a stable operation ID. Renew review if the preview changes. After an unknown write, query `knowledge_changes({ operationId, limit: 0 })` using that same ID before another write.
4. **Deliver.** Open the publication receipt's `target` with `knowledge_view({ target })`. Report the actual paper and group counts, omissions, and extent of lookup or full-text coverage. If approval is pending, report the preview and its scope. Use the same collection slug for incremental additions. Existing Wiki articles retain their content.

Use one to 500 entries per file, up to 1 MiB. `collection` is a stable lowercase slug of 1–64 characters. Each entry needs a title and at least one stable identifier (`doi`, `arxiv`, or a stable `url`). An entry can belong to up to eight group paths, each up to three levels deep. Include at most 60 distinct group paths and prefixes in the manifest.

```json
{
  "schemaVersion": 1,
  "collection": "visual-memory-literature",
  "title": "Visual memory literature",
  "entries": [
    {
      "title": "A study of visual memory",
      "url": "https://example.org/papers/visual-memory",
      "year": 2025,
      "groups": [["Survey classifications", "Retrieval"], ["Applications", "Video"]],
      "metadataSourceUrl": "https://example.org/papers/visual-memory"
    }
  ]
}
```

Set `metadataSourceUrl` only for a source actually checked against the entry. This records the agent's metadata check. A listing supports inclusion in its stated group. To claim findings, evaluation, or a relationship between papers, obtain and cite evidence for that claim in a selected-source research graph. Keep supplemented papers distinguishable using groups when provenance matters, and report entries that could not be identified.
