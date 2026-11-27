# Manage the library

Use exact returned IDs and current revisions. Take the library identity from a relevant result. A small, focused search or list is enough to locate most targets.

## Rename and classify

- `knowledge_rename` renames a source display name, article title, or library title. Use the exact source-version ID or library ID and its saved `nameRevision` as `expectedNameRevision`. For a title-only article change use its exact page ID and `expectedRevision`. Include edits to content or evidence in a maintenance candidate. An unchanged name needs no write. Source display names apply to all versions of that logical source.
- `knowledge_catalog_update` sets an article's category or moves a logical source. Supply the current library ID, target and revision. For a source it takes an array of relative folder segments plus `expectedFolderRevision`. An empty array selects the root. Read back the result.

## Delete and discard

Preview a requested deletion with `knowledge_delete(action: "preview")` using the exact library, kind, and current article or source-version ID. Tell the user which articles and relations will be removed or updated, whether the current batch will cancel, and that fixed history and original data are retained. Obtain explicit confirmation of this impact. Apply with `action: "delete"`, the same target, `expectedChangeSequence`, `impactHash`, and a stable operation ID. A changed preview needs new confirmation. Verify the receipt and resulting catalog.

Discard only at explicit request. Read the exact pending candidate and report any cancellation of its linked active batch. Call `wiki_apply(action: "discard")` with exact ID, hash, base revision and operation ID. Verify the cancelled state. A decision to skip publication alone leaves the candidate pending.

## Read exact evidence

- View relevant current objects with `knowledge_read`. Use `kind: "page_history"` to list saved versions and `kind: "page"` with a revision for the exact body. Page citation references are paginated even when the full citation ID list is present.
- Use the exact `sourceVersionId` and `extractionId` for saved evidence. `partialBlockIds`, `warningsTruncated`, `quoteTruncated` and `locatorTruncated` mark previews. Read the full anchor by ID when necessary. For an oversized quote or formula, use `knowledge_read(kind: "anchor", part: "quote" | "formula", textOffset, textLength)`, follow Unicode code-point offsets, and verify the reconstructed part against `partHash`.
- `knowledge_health` reports structural findings, including missing references, possible duplicate titles, isolation, declared contradictions, updated originals, pending extraction, and broken body links. Use requested checks and follow pagination. Read and verify affected pages before proposing a repair. A structural finding needs interpretation in context.

## Keep or export fixed evidence

`evidence_pack` creates, retains or releases exact evidence. Read the saved version with `knowledge_read(kind: "pack", id)`. Use `knowledge_export` for supported JSON or Markdown content. Returning text and saving to the user's location have separate confirmation. Report only the actual result.

After an unknown write, check the original operation ID with `knowledge_changes` and a minimal limit before acting. Never replay an uncertain write.
