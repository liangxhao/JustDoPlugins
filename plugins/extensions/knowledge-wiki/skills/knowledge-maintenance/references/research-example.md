# Example of a two-paper research graph

Given two already archived PDFs with verified usable extraction, start one research with their exact IDs. Search the selected evidence for the specific research question, then open additional windows only as needed.

Suppose `research_evidence({ id, mode: "passages", terms: ["trials", "triplicate"] })` returned both passages below from the source text. Copy the actual reference strings from the tool result. There is no need to repeat the passage text in a draft argument.

| Reference | Locator | Passage |
| --- | --- | --- |
| `1:2@0+37~a602d31c` | Paper A, physical page 2 | The study used three repeated trials. |
| `2:3@0+40~d51c20b9` | Paper B, physical page 3 | Each condition was tested in triplicate. |

Save this patch using the actual research ID and a distinct operation ID:

```json
{
  "action": "save",
  "id": "<research id from research_start>",
  "version": 0,
  "operationId": "example-draft-1",
  "nodes": [
    {
      "key": "first-method",
      "kind": "method",
      "title": "First study's repeat-trial design",
      "claims": [{
        "text": "The first study used three repeated trials.",
        "evidence": ["1:2@0+37~a602d31c"]
      }]
    },
    {
      "key": "second-method",
      "kind": "method",
      "title": "Second study's triplicate conditions",
      "claims": [{
        "text": "The second study tested each condition in triplicate.",
        "evidence": ["2:3@0+40~d51c20b9"]
      }]
    }
  ],
  "relations": [{
    "key": "replication-comparison",
    "from": "first-method",
    "to": "second-method",
    "kind": "compares",
    "text": "Both report three repeats. The second specifies three tests per condition.",
    "evidence": ["1:2@0+37~a602d31c", "2:3@0+40~d51c20b9"]
  }]
}
```

The example compares trial structure and gives no evidence that the outcomes agree. A complete task should also cover relevant results and limitations. If pertinent sections cannot be located or interpreted, describe the actual omissions. Verify the latest draft and all selected sources before obtaining approval or using an explicit one-off publication authorization.

Legacy evidence references of the form `{ ref: "1:2", quote: "actual excerpt" }` remain usable. Prefer passage references when their excerpt supports the intended claim.
