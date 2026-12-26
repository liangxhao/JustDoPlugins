---
name: plotly-charting
description: Create, inspect and revise scientific and engineering charts with the Plotly extension. 用于科研绘图、误差棒、置信带、三维图、精细排版及修改已打开或已保存的图表。
---

# Plotly figures

Use native Plotly.js trace and layout attributes. Keep measurements, units and missing values intact. Distinguish measured data from fitted values, uncertainty bounds and illustrative examples. Ask for a missing uncertainty definition before labeling a band or error bar. Never infer confidence from display precision.

## Choose the correct target

- For an authorized open editor, read `plot_snapshot` for documentId, dirty state and contentStamp. Use `plot_query` for exact values. Apply a single batch with `plot_apply` using documentId, baseContentStamp, a unique operationId and patch. Confirm `applied` before reporting success. Read a fresh stamp before another change. To persist a draft when requested, use `plot_save` with a fresh operationId, documentId and baseContentStamp. Use mode `copy` for an opened file. Check savedDocument and revision.
- For a saved library figure, find its ID using `list_documents`, then use `read_document` for the latest revision. Supply id, expectedRevision and patch to `update_plot`. Use `open_document` only to open an existing document. A saved revision does not confirm a live draft changed.
- After any conflict or unknown outcome, read again and compare before changing anything. Do not replay creates, updates or saves. If the target is ambiguous, ask which figure to edit.

## Compose a new figure

Discover the tools actually available to this conversation. Call `list_plot_types` for the available traces. Browse the installed Plotly schema with `describe_plot_attributes`, e.g. scope `scatter`, path `["error_y","type"]` or scope `layout`, path `["annotations","text"]`. Omit item indices in schema paths. Narrow the path or page through keys and enumerations. The reference describes upstream attributes. Use the resource rules below.

Call `create_plot` once with a library title, data and optional layout, frames and interaction config. The following example shows synthetic data with absolute vertical errors.

```json
{
  "title": "Calibration",
  "data": [{
    "type": "scatter", "mode": "markers", "name": "Measured",
    "x": [1, 2, 3], "y": [2.1, 4.1, 6.2],
    "error_y": {"type": "data", "array": [0.12, 0.16, 0.21], "visible": true}
  }],
  "layout": {
    "xaxis": {"title": {"text": "Current (mA)"}},
    "yaxis": {"title": {"text": "Voltage (V)"}, "tickformat": ".2f"}
  }
}
```

- For asymmetric errors, use nonnegative distances in array and arrayminus with symmetric false. For confidence bands, sort aligned observations by x, then add lower and upper scatter lines on identical x values. On the upper line set fill to `tonexty` and a translucent fillcolor. Plot the estimate on top and label confidence level and method only if known.
- For a gridded surface use `surface` with z rows indexed by y, columns by x. For irregular point clouds use `scatter3d`. Set scene axis titles and aspectmode according to physical units. Use `scattergl` for dense point sets when WebGL is available.
- For aligned panels assign axis references x2/y2 and define layout.xaxis2/yaxis2 with domains and anchors. Use layout annotations, shapes, legend, margins, fonts and axis tickformat to refine output. Prefer SVG-based traces when vector fidelity matters. WebGL layers can be rasterized in SVG.
- Use `scattergeo` or `choropleth` for geographic context with bundled outlines or embedded GeoJSON. Use `scattermap`, `densitymap` or `choroplethmap` for maps. For an offline figure choose white-bg. For online tiles set layout.map.style to open-street-map, carto-positron, carto-darkmatter or carto-voyager. Custom layout.map.layers accept raster type and sourcetype, below "traces" and source as an array of HTTPS XYZ templates without credentials or query strings. The user connects the displayed templates in Online for this view. Do not claim online resources loaded from an MCP success. Avoid text, non-circle symbols, cluster, menus, sliders and data frames.
- Online imports CORS-enabled CSV, TSV, Figure JSON, GeoJSON or image data. JavaScript is reviewed and run by the user in an isolated editor, never executed from a figure or MCP arguments. Use native figure patches for automated edits. For SVG choose Native for fidelity or Vector for paths. The latter traces 3D projections at output resolution.
- Use whole labels enclosed in dollar signs for TeX math, e.g. `$E=mc^2$`. Use base or AMS commands. Use the built-in player for named native frames. Playback previews the timeline and returns to its initial data. Stop before editing.
- Prefer embedded arrays. Only embedded PNG, JPEG and WebP still images are accepted for image sources. Use config only for interaction preferences in the tool schema. Keep figures within 256 traces, 500 frames and 64 MiB. Avoid external resources and links.

## Read and patch bounded data

For Plotly.py typed arrays query the object containing dtype and bdata using mode `decoded`. Offset and limit apply to the flattened row-major values. Read shape and dtype before mapping indices. Non-finite values are returned as strings. To change encoded data, replace the entire array object with JSON numbers and nulls or a valid encoded array.

Use `read_plot` with id for saved figures or `plot_query` for current drafts. Request path `["data",0,"y"]`, offset and limit (default 25, maximum 1000). Use mode `keys` to discover fields before fetching large nested objects. Each page is limited to 64 KiB. Advance offset by the number of items returned while hasMore is true. Compare saved revisions across pages. For live pages also compare documentId, generation and editVersion.

Both update tools accept the same patch. This example appends aligned points and errors to the calibration trace and changes its legend label.

```json
{"operations":[
  {"op":"append","path":["data",0,"x"],"value":[4]},
  {"op":"append","path":["data",0,"y"],"value":[8]},
  {"op":"append","path":["data",0,"error_y","array"],"value":[0.25]},
  {"op":"set","path":["data",0,"name"],"value":"Sensor A"}
]}
```

Use string keys and zero-based numeric indices. Set missing parent objects first. To remove an existing item use `remove` without value. A set at path [] replaces the full figure. Preserve unrelated traces, formatting and annotations. Confirm exported files separately through the App download flow.
