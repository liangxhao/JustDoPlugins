---
name: sculta-modeling
description: Create, inspect, and revise 3D models with Sculta-Pipe in the Sculta extension. 适用于给定尺寸建模、查询几何和修改已打开或已保存的模型。
---

# Sculta 3D modeling

- Use the Sculta MCP tools for user requests to build or revise geometry. Read `model_language` for the installed version's syntax. Work in millimetres unless the user requests another scale.
- Write a self-contained script. Name the parts and express dimensions explicitly. For a simple example, `plate = box(40, 30, 12) | cut(cyl(5, 24))` makes a plate with a through-hole. Use separate named parts for assemblies. A model script must not depend on external files or programs.
- Use `create_model` to save and open a new model. For an existing saved document, read its current revision and use `replace_model`. Check the operation result before reporting a change or retrying an uncertain write.
- For an authorized open editor, use `model_query` to read the full current script and its content stamp. Pass that stamp to `model_apply` with a new operation ID. Use `model_snapshot` for a short status view and `model_save` to persist changes when requested. Keep draft changes separate from edits to a saved revision.
- Surface engine errors and request missing dimensions when the task depends on them. The user can inspect the canvas and export GLB, STL, STEP, 3MF or PNG from the App. STEP and 3MF carry the model unit. STL coordinates are exported in millimetres.
