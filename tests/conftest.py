"""Lets the tests run side by side (pytest -n 4): simulations write to fixed file names, so each worker gets its own folder.
This runs before any test file is imported, so they all pick up the changed folder."""
import os

from engine import sim

worker = os.environ.get("PYTEST_XDIST_WORKER")
if worker:
    sim.WORK = sim.ROOT / ".work" / worker
    sim.WORK.mkdir(parents=True, exist_ok=True)
