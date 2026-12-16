#!/usr/bin/env python3
"""Fail when a string a target compiles is missing from its String Catalog.

Xcode extracts every localizable literal into .stringsdata files during a
build. This compares those keys with each target's catalogs and requires a
translation for every shipped language, mirroring Studio's locale parity
test. The iOS app, Watch app, both widget extensions and Share Extension are checked.
Usage: check-localization.py <DerivedData path>
"""
import glob
import json
import os
import sys

LANGUAGES = ["es", "ru"]
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGETS = {
    "Tilecast": {"Localizable": "Tilecast/Resources/Localizable.xcstrings"},
    "TilecastWatch": {"Localizable": "TilecastWatch/Resources/Localizable.xcstrings"},
    "TilecastWatchWidgets": {"Localizable": "TilecastWatchWidgets/Localizable.xcstrings"},
    "TilecastWidgets": {"Localizable": "TilecastWidgets/Localizable.xcstrings"},
    "TilecastShare": {"Localizable": "TilecastShare/Localizable.xcstrings"},
}


def translated(localization):
    """A string unit, or plural or device variations whose every form is translated."""
    if "variations" in localization:
        forms = [form for kind in localization["variations"].values() for form in kind.values()]
        return bool(forms) and all(translated(form) for form in forms)
    unit = localization.get("stringUnit", {})
    return unit.get("state") == "translated" and bool(unit.get("value"))


def extracted_keys(derived_data, target):
    pattern = os.path.join(
        derived_data, f"Build/Intermediates.noindex/Tilecast.build/*/{target}.build/**/*.stringsdata"
    )
    keys = {}
    for path in glob.glob(pattern, recursive=True):
        for table, entries in json.load(open(path)).get("tables", {}).items():
            for entry in entries:
                keys.setdefault(table, set()).add(entry["key"])
    return keys


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    problems = []
    total = 0
    for target, catalogs in TARGETS.items():
        keys = extracted_keys(sys.argv[1], target)
        if not keys:
            problems.append(f"{target}: no .stringsdata found. Build it with SWIFT_EMIT_LOC_STRINGS first.")
            continue
        total += sum(map(len, keys.values()))
        for table, used in sorted(keys.items()):
            if table not in catalogs:
                problems.append(f"{target} {table}: no String Catalog for this table")
                continue
            strings = json.load(open(os.path.join(ROOT, catalogs[table])))["strings"]
            for key in sorted(used):
                localizations = strings.get(key, {}).get("localizations", {})
                for language in LANGUAGES:
                    if not translated(localizations.get(language, {})):
                        problems.append(f"{target} {table}: {language} missing {key!r}")
            for key in sorted(set(strings) - used):
                problems.append(f"{target} {table}: unused key {key!r}")
    if problems:
        print("\n".join(problems))
        sys.exit(1)
    print(f"Localization complete: {total} keys in {', '.join(['en', *LANGUAGES])} across {len(TARGETS)} targets.")


if __name__ == "__main__":
    main()
