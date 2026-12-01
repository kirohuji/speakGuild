#!/usr/bin/env python3
"""Build and run the actual Swift session in a silent, standalone simulator app."""
import argparse
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tempfile

package = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--device", help="Available iOS simulator UDID")
args = parser.parse_args()
arch = "arm64" if platform.machine() == "arm64" else "x86_64"
sdk = subprocess.check_output(["xcrun", "--sdk", "iphonesimulator", "--show-sdk-path"], text=True).strip()
scratch = Path(tempfile.gettempdir()) / "manyu-learning-audio-sim-core"
subprocess.run([
    "swift", "build", "--package-path", str(package / "Core"), "--scratch-path", str(scratch),
    "--triple", arch + "-apple-ios15.0-simulator", "--sdk", sdk,
    "--target", "LearningAudioCore", "--skip-update",
], check=True)
os.environ["SDKROOT"] = sdk
bins = [p.parent for p in scratch.rglob("debug/Modules/LearningAudioCore.swiftmodule")]
if not bins:
    # Swift modules are directories for some SwiftPM toolchains.
    bins = [p for p in scratch.rglob("debug/Modules") if (p / "LearningAudioCore.swiftmodule").exists()]
modules = bins[0]
debug = modules.parent
work = Path(tempfile.mkdtemp(prefix="manyu-session-harness-"))
app = work / "ManyuAudioSessionTests.app"
app.mkdir()
sources = []
for source in [package / "ios/Sources/LearningAudioPlugin/LearningPlaybackSession.swift",
               package / "ios/Tests/SessionHarness.swift"]:
    copied = work / source.name
    shutil.copy2(source, copied)
    sources.append(str(copied))
objects = [str(p) for name in ["LearningAudioCore.build", "ZIPFoundation.build"]
           for p in (debug / name).glob("*.o")]
subprocess.run([
    "xcrun", "--sdk", "iphonesimulator", "swiftc", "-swift-version", "5", "-parse-as-library",
    "-target", arch + "-apple-ios15.0-simulator", "-sdk", sdk, "-I", str(modules),
    *sources, *objects, "-lz", "-o", str(app / "SessionHarness"),
], check=True)
for bundle in debug.glob("*.bundle"):
    shutil.copytree(bundle, app / bundle.name)
import plistlib
with (app / "Info.plist").open("wb") as handle:
    plistlib.dump({
        "CFBundleExecutable": "SessionHarness", "CFBundleIdentifier": "app.manyu.audio-session-tests",
        "CFBundleName": "Audio Session Tests", "CFBundlePackageType": "APPL",
        "CFBundleVersion": "1", "CFBundleShortVersionString": "1.0",
        "MinimumOSVersion": "15.0", "LSRequiresIPhoneOS": True, "UIBackgroundModes": ["audio"],
        "UIDeviceFamily": [1, 2], "UILaunchScreen": {},
    }, handle)
subprocess.run(["codesign", "--force", "--sign", "-", str(app)], check=True)
devices = json.loads(subprocess.check_output(["xcrun", "simctl", "list", "devices", "available", "--json"], text=True))
available = [d for group in devices["devices"].values() for d in group if "iPhone" in d["name"]]
device = next((d for d in available if d["udid"] == args.device), None) if args.device else next(
    (d for d in available if d["state"] == "Booted"),
    max(available, key=lambda d: d.get("lastBootedAt", "")) if available else None,
)
if not device:
    raise SystemExit("No matching available iOS simulator")
if device["state"] != "Booted":
    subprocess.run(["xcrun", "simctl", "boot", device["udid"]], check=True)
subprocess.run(["xcrun", "simctl", "bootstatus", device["udid"], "-b"], check=True, timeout=120)
subprocess.run(["xcrun", "simctl", "install", device["udid"], str(app)], check=True, timeout=60)
container = Path(subprocess.check_output([
    "xcrun", "simctl", "get_app_container", device["udid"], "app.manyu.audio-session-tests", "data"
], text=True).strip())
result_file = container / "Documents/test-result.json"
result_file.unlink(missing_ok=True)
result = subprocess.run([
    "xcrun", "simctl", "launch", "--console", "--terminate-running-process",
    device["udid"], "app.manyu.audio-session-tests",
], text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=90)
print(result.stdout)
if not result_file.exists():
    raise SystemExit("Native session simulator tests exited without a result file")
outcome = json.loads(result_file.read_text())
if not outcome.get("success"):
    raise SystemExit("Native session simulator tests failed: " + outcome.get("message", "unknown error"))
print("MANYU_SESSION_TEST SUCCESS " + str(outcome["assertions"]) + " " + outcome["message"])
print("Native session simulator tests passed on " + device["name"])
