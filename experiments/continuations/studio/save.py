"""Save a commission after its inspected department scripts have run."""

import sys
from pathlib import Path

import bpy

bpy.ops.wm.save_as_mainfile(
    filepath=str(Path(sys.argv[sys.argv.index("--") + 1]).resolve())
)
