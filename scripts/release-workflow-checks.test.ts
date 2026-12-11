import { describe, expect, test } from "bun:test";
import { comparesStamp, runsScript } from "./release-workflow-checks";

const REBUILD = "scripts/rebuild-native.sh";

describe("runsScript", () => {
  test("counts a run step and a command inside a run block", () => {
    expect(runsScript([`        run: bash ${REBUILD}`], REBUILD)).toBe(true);
    expect(
      runsScript(
        [`          EXPECTED="$(bash scripts/native-deps-stamp.sh)"`],
        "scripts/native-deps-stamp.sh",
      ),
    ).toBe(true);
    expect(runsScript([`          bash ${REBUILD}`], REBUILD)).toBe(true);
  });

  test("ignores a step name, a comment and a trailing comment", () => {
    expect(runsScript([`      - name: bash ${REBUILD}`], REBUILD)).toBe(false);
    expect(runsScript([`      # bash ${REBUILD}`], REBUILD)).toBe(false);
    expect(runsScript([`        run: echo done # bash ${REBUILD}`], REBUILD)).toBe(false);
  });

  test("ignores a command that only prints the script", () => {
    expect(runsScript([`        run: echo "bash ${REBUILD}"`], REBUILD)).toBe(false);
    expect(runsScript([`          printf 'bash ${REBUILD}'`], REBUILD)).toBe(false);
  });

  test("ignores printed text inside a compound command", () => {
    expect(runsScript([`        run: true && echo "bash ${REBUILD}"`], REBUILD)).toBe(false);
    expect(runsScript([`        run: ok || printf '%s' "bash ${REBUILD}"`], REBUILD)).toBe(false);
    expect(runsScript([`          cd x; echo "a; bash ${REBUILD}"`], REBUILD)).toBe(false);
  });

  test("ignores printed text in single quotes after a separator", () => {
    expect(runsScript([`        run: echo 'cd x; bash ${REBUILD}'`], REBUILD)).toBe(false);
    expect(runsScript([`          echo "it's"; bash ${REBUILD}`], REBUILD)).toBe(true);
  });

  test("counts a script run after a separator or inside a substitution", () => {
    expect(runsScript([`        run: cd x && bash ${REBUILD}`], REBUILD)).toBe(true);
    expect(runsScript([`          if ! bash ${REBUILD}; then`], REBUILD)).toBe(true);
    expect(runsScript([`          echo "$(bash ${REBUILD})"`], REBUILD)).toBe(true);
  });

  test("does not match a different script", () => {
    expect(runsScript([`        run: bash scripts/x.sh`], REBUILD)).toBe(false);
    expect(runsScript([`        run: bash ${REBUILD}.bak`], REBUILD)).toBe(false);
  });
});

describe("comparesStamp", () => {
  const compare = `          if [ "$BUILT_FOR" != "$EXPECTED" ]; then`;

  test("needs the comparison and a later exit 1", () => {
    expect(
      comparesStamp([compare, `            echo "x"`, `            exit 1`, `          fi`]),
    ).toBe(true);
  });

  test("fails when only the expected stamp is generated", () => {
    expect(comparesStamp([`          EXPECTED="$(bash scripts/native-deps-stamp.sh)"`])).toBe(
      false,
    );
  });

  test("ignores an exit 1 that follows the closing fi", () => {
    expect(
      comparesStamp([compare, `            echo "x"`, `          fi`, `          exit 1`]),
    ).toBe(false);
  });

  test("fails when the comparison has no exit 1, or is commented out", () => {
    expect(comparesStamp([compare, `          fi`])).toBe(false);
    expect(comparesStamp([`          # ${compare.trim()}`, `            exit 1`])).toBe(false);
  });
});
