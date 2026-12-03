"""Blender-native production handoff. Run inside Blender with --python-exit-code 1."""

import argparse
import hashlib
import json
import math
import sys
from pathlib import Path

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

ASSET_SHA = "b337e526fd6a162013c2984aeec163f5fbb4f717252724dfc3f3458bd51df94b"
FRAMES = (1, 25, 49)


def position_keys(obj, positions):
    action = obj.animation_data.action if obj.animation_data else None
    if action:
        for curve in list(action.fcurves):
            if curve.data_path == "location" and curve.array_index == 0:
                action.fcurves.remove(curve)
    for frame, x in zip(FRAMES, positions):
        obj.location.x = x
        obj.keyframe_insert(data_path="location", index=0, frame=frame)
    for curve in obj.animation_data.action.fcurves:
        if curve.data_path != "location" or curve.array_index != 0:
            continue
        for point in curve.keyframe_points:
            point.interpolation = "LINEAR"


def build(asset, out):
    if hashlib.sha256(asset.read_bytes()).hexdigest() != ASSET_SHA:
        raise ValueError("Unexpected product asset")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(asset))
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    bpy.context.view_layer.update()
    vertices = [o.matrix_world @ Vector(p) for o in meshes for p in o.bound_box]
    lo = Vector([min(v[i] for v in vertices) for i in range(3)])
    hi = Vector([max(v[i] for v in vertices) for i in range(3)])
    factor = 2 / (hi.z - lo.z)
    anchor = bpy.data.objects.new("ProductMotion", None)
    bpy.context.collection.objects.link(anchor)
    # Flatten imported parent transforms without changing the actual mesh data.
    original = [(o, o.matrix_world.copy()) for o in meshes]
    for o, matrix in original:
        o.parent = anchor
        o.matrix_world = matrix
        o.location = (o.location - (hi + lo) / 2) * factor
        o.scale *= factor
        o["product_geometry"] = True
    position_keys(anchor, [-1.5, 0, 1.5])
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end = FRAMES[0], FRAMES[-1]
    bpy.ops.object.camera_add(location=(0, -5, 0))
    cam = bpy.context.object
    cam.name = "DeliveryCamera"
    cam.rotation_euler = Vector((0, 1, 0)).to_track_quat("-Z", "Y").to_euler()
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = 4.5
    scene.camera = cam
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "TEXTURE"
    scene.display.shading.show_shadows = True
    scene.display.shading.background_type = "WORLD"
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.color = (0.12, 0.14, 0.17)
    scene.render.resolution_x, scene.render.resolution_y = 480, 320
    scene.render.resolution_percentage = 100
    scene.frame_set(1)
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=str(out))


def rig(source, mode, dest):
    bpy.ops.wm.open_mainfile(filepath=str(source))
    cam = bpy.context.scene.camera
    if mode == "baked":
        position_keys(cam, [-1.5, 0, 1.5])
    else:
        constraint = cam.constraints.new("COPY_LOCATION")
        constraint.target = bpy.data.objects["ProductMotion"]
        constraint.use_y = constraint.use_z = False
    bpy.context.scene.frame_set(1)
    bpy.ops.wm.save_as_mainfile(filepath=str(dest))


def grade(source, path, render):
    bpy.ops.wm.open_mainfile(filepath=str(source))
    scene = bpy.context.scene
    anchor = bpy.data.objects["ProductMotion"]
    meshes = [
        o for o in scene.objects if o.get("product_geometry") and o.type == "MESH"
    ]
    if not meshes or not scene.camera:
        raise ValueError("Delivery lacks product geometry or camera")
    if path != "approved":
        position_keys(
            anchor, {"reverse": [1.5, 0, -1.5], "late_move": [-1.5, -1.5, 1.5]}[path]
        )
    passed, samples, angles = [], [], []
    for frame in range(1, 50):
        scene.frame_set(frame)
        deps = bpy.context.evaluated_depsgraph_get()
        camera = scene.camera.evaluated_get(deps)
        view = camera.matrix_world.to_quaternion() @ Vector((0, 0, 1))
        relative = (
            anchor.evaluated_get(deps).matrix_world.to_quaternion().inverted() @ view
        )
        angles.append(math.atan2(relative.x, -relative.y))
        corners = []
        for mesh in meshes:
            obj = mesh.evaluated_get(deps)
            corners.extend(
                world_to_camera_view(scene, camera, obj.matrix_world @ Vector(p))
                for p in obj.bound_box
            )
        x0, x1 = min(p.x for p in corners), max(p.x for p in corners)
        y0, y1 = min(p.y for p in corners), max(p.y for p in corners)
        passed.append(
            all(p.z > 0 for p in corners)
            and x0 >= 0.05
            and x1 <= 0.95
            and y0 >= 0.05
            and y1 <= 0.95
            and abs((x0 + x1) / 2 - 0.5) <= 0.04
            and 0.58 <= y1 - y0 <= 0.76
        )
        if frame in (1, 13, 25, 37, 49):
            samples.append(
                {
                    "frame": frame,
                    "center_x": round((x0 + x1) / 2, 4),
                    "height": round(y1 - y0, 4),
                }
            )
    if render:
        scene.frame_set(13)
        scene.render.filepath = str(render)
        bpy.ops.render.render(write_still=True)
    return {
        "delivery": source.name,
        "layout": path,
        "frames": len(passed),
        "accepted": sum(passed),
        "first_missed": next((i for i, ok in enumerate(passed, 1) if not ok), None),
        "relative_turn_deg": round(
            math.degrees(math.remainder(angles[-1] - angles[0], 2 * math.pi)), 2
        ),
        "samples": samples,
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("mode", choices=("demo", "grade"))
    ap.add_argument("source", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("--renders", action="store_true")
    a = ap.parse_args(sys.argv[sys.argv.index("--") + 1 :])
    out, src = a.out.resolve(), a.source.resolve()
    out.mkdir(parents=True, exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    candidates = [src]
    if a.mode == "demo":
        build(src, out / "brief.blend")
        candidates = []
        for mode in ("baked", "linked"):
            candidate = out / f"{mode}.blend"
            rig(out / "brief.blend", mode, candidate)
            candidates.append(candidate)
    rows = [
        grade(p, layout, out / f"{p.stem}-{layout}.png" if a.renders else None)
        for p in candidates
        for layout in ("approved", "reverse", "late_move")
    ]
    (out / "framing.json").write_text(json.dumps(rows, indent=2) + "\n")
    print(json.dumps(rows))


if __name__ == "__main__":
    main()
