---
name: spreadsheet-workbooks
description: 创建预算、排期和库存表，编辑单元格、公式和格式，排序、筛选和检查数据。支持 XLSX、CSV、TSV 和完整工作簿 JSON。
---

Discover the spreadsheet tools available through the enabled OpenClaw extension.
Use the user's data and label any examples. Resolve an editor through the exact
view authorized by the host when several workbooks are open.

## Create or edit a saved workbook

- Create and open a workbook from headers and rows with `create_spreadsheet`.
  Strings are literal. Enter formulas with the explicit `formula` field.
- Read a saved workbook and its revision with `read_document`, or use `read_range`
  for a range of values and formulas. Pass the exact document ID, sheet ID and
  `expectedRevision` when updating cells with `update_cells`.
  When only `dataBytes` is returned with the metadata, inspect sheets by ID and read ranges in pages.
- Inspect supported operations, sheets, styles, ranges or resources with
  `inspect_spreadsheet`. Apply one operation per `edit_spreadsheet` call at the
  current revision. Use the engine's worksheet and row or column commands to
  maintain formula references.

## Continue work in the current editor

- Discover the tools for the authorized view. Read unsaved changes with
  `spreadsheet_snapshot`, `spreadsheet_query` or `spreadsheet_inspect`.
- Apply one operation with `spreadsheet_apply` and a fresh `baseContentStamp`
  and unique `operationId`. Use `patch.operation` for formatting, clearing,
  merging, worksheet and row or column changes, freezing, sorting and filtering.
  For cell updates, `patch.operation` and `patch.sheetId` with `patch.cells`
  are alternative forms. Use zero-based coordinates and inclusive range endpoints.
  After copying a sheet, read the generated sheet ID in the returned snapshot.
- Set styles using the fields returned by `spreadsheet_inspect`. A style such as
  `{bl:1,bg:{rgb:'#E8F0FE'},n:{pattern:'#,##0.00'}}` preserves values and unspecified
  styles. Request `discardValues` explicitly when the user intends to merge and
  discard existing cell contents. Keep at least one worksheet visible.
- Treat an `applied` result as a change to the current editor. When asked to save,
  use `spreadsheet_save` with the exact `documentId`, a fresh `baseContentStamp`
  and a new `operationId`. Mode `document` saves to the library and `copy`
  creates a new library document. Read `savedDocument` for the saved revision and
  `snapshot` for the current editor state. Later edits may still need saving.
  `snapshotUnavailable` after `saved` or `copied` still confirms persistence.
  Use complete workbook data when saving a full document. After a conflict or
  uncertain result, verify current state before issuing a new operation.

## Save source files or export a copy

- Open workspace files through the host-issued file resource. Keep resource tokens
  out of model context. Use the editor's Save action for a user-approved write to
  the original file with an ETag check. `spreadsheet_save` supports `copy` for an
  open source file. A library copy leaves the source file intact.
- Save a library copy or export full workbook JSON to preserve filter, validation
  and conditional-format rules. Use a copy or JSON when source XLSX writing
  rejects changes to sheets, rows, columns, layouts or those rules.
- Export the active sheet's values as CSV or TSV. Source CSV and TSV save requires
  values only. Use a library copy or full workbook JSON for formulas, formatting
  and rules. Let the engine handle formulas and retain the original file when the
  user needs Excel features outside the supported scope.
