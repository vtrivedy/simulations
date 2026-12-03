#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
work="$root/runs/relief"
mkdir -p "$work"

case "${1:-s2}" in
  s2)
    envdir="$work/venv"
    [[ -x "$envdir/bin/python" ]] || uv venv --python 3.11 "$envdir"
    uv pip install --python "$envdir/bin/python" numpy==1.26.4 setuptools==69.5.1 wheel==0.48.0
    if ! "$envdir/bin/python" -c 'import vec_noise' 2>/dev/null; then
      # This release's legacy setup.py expects __builtins__ to be a module.
      # Execute the published build script as a script, with NumPy already installed.
      curl -fsSL https://files.pythonhosted.org/packages/65/0f/11ca3df43ace7f9cdb1aeed855879331a53203c643f90da1cf711e6ab296/vec_noise-1.1.4.zip -o "$work/noise.zip"
      "$envdir/bin/python" - "$work" <<'PY'
from hashlib import sha256
from pathlib import Path
import sys, zipfile
dest = Path(sys.argv[1])
src = dest / "noise.zip"
if sha256(src.read_bytes()).hexdigest() != "3f86a7fb1dc7fb2b489066f9b9e5902da7bb727f727460d524eca16e8a6c844e":
    raise ValueError("Unexpected vec-noise source archive")
with zipfile.ZipFile(src) as archive:
    archive.extractall(dest)
PY
      (cd "$work/vec_noise-1.1.4" && "$envdir/bin/python" setup.py bdist_wheel)
      uv pip install --python "$envdir/bin/python" "$work"/vec_noise-1.1.4/dist/*.whl
    fi
    uv pip install --python "$envdir/bin/python" luxai-s2==3.0.1 numpy==1.26.4 scipy==1.17.1 matplotlib==3.9.4 gymnasium==1.4.0 pettingzoo==1.28.0
    ;;
  champion)
    bash "$0" s2
    envdir="$work/venv"
    rev=ecd6d6a9b565328d5665860b186540f892366bdb
    if [[ ! -d "$work/champion" ]]; then
      git clone -q https://github.com/ryandy/Lux-S2-neurips-public.git "$work/champion"
      git -C "$work/champion" checkout -q "$rev"
    fi
    [[ "$(git -C "$work/champion" rev-parse HEAD)" == "$rev" ]]
    uv pip install --python "$envdir/bin/python" cmake==3.31.10
    curl -fsSL https://raw.githubusercontent.com/nlohmann/json/v3.11.3/single_include/nlohmann/json.hpp -o "$work/champion/src/lux/nlohmann_json.hpp"
    "$envdir/bin/cmake" -S "$work/champion" -B "$work/champion/build" -DBUILD_WARNINGS=OFF -DCMAKE_BUILD_TYPE=Release
    "$envdir/bin/cmake" --build "$work/champion/build" -j 4
    ;;
  s3)
    envdir="$work/s3-venv"
    [[ -x "$envdir/bin/python" ]] || uv venv --python 3.11 "$envdir"
    uv pip install --python "$envdir/bin/python" luxai-s3==0.2.1 'jax[cpu]==0.4.38' numpy==1.26.4 flax==0.10.4 chex==0.1.89 six==1.17.0
    ;;
  studio)
    mkdir -p "$work/studio"
    curl -fsSL https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea/Models/WaterBottle/glTF-Binary/WaterBottle.glb -o "$work/studio/WaterBottle.glb"
    ;;
  *) echo "usage: bash setup.sh {s2|champion|s3|studio}" >&2; exit 2 ;;
esac
