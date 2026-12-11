import * as assert from "assert";
import { BuildContext, getBuildSystem } from "../../buildSystem";

const ctx: BuildContext = {
  buildDir: "./",
  sdk: "/opt/flex-secure-sdk",
  sdkModel: "flex",
  targetDirName: "flex",
  packageName: "app-pkg",
  useCase: { name: "debug", flags: "DEBUG=1" },
  variant: { name: "COIN", selected: "BOL" },
};

suite("Build system Test Suite", () => {
  test("make builds with the use case and the variant", () => {
    const make = getBuildSystem("make");
    assert.strictEqual(make.build(ctx), "export BOLOS_SDK=$(echo /opt/flex-secure-sdk) && make -C ./ -j DEBUG=1 COIN=BOL");
    assert.strictEqual(make.build({ ...ctx, useCase: { name: "release", flags: "" }, variant: undefined }),
      "export BOLOS_SDK=$(echo /opt/flex-secure-sdk) && make -C ./ -j ");
    assert.match(make.build({ ...ctx, useCase: { name: "use_test_keys", flags: "" }, variant: undefined }), /-j use_test_keys$/);
  });

  test("cmake builds the preset of the device with the use case and the variant", () => {
    const script = getBuildSystem("cmake").build(ctx);
    assert.match(script, /^export BOLOS_SDK=\$\(echo \/opt\/flex-secure-sdk\) && cd \.\/ && /);
    assert.match(script, /cmake --preset flex --fresh -DDEBUG=1 -DCOIN=BOL /);
    assert.match(script, /cmake --build --preset flex$/);
  });

  test("cmake rejects use case flags unsafe in a shell command", () => {
    assert.throws(() => getBuildSystem("cmake").build({ ...ctx, useCase: { name: "x", flags: "FOO=$(id)" } }), /Unsupported character/);
  });

  test("cargo builds the package with the debug feature and renames the outputs", () => {
    const script = getBuildSystem("cargo").build(ctx);
    assert.match(script, /cargo ledger build flex -- --features debug -Zunstable-options --artifact-dir=build\/flex\/bin/);
    assert.match(script, /mv build\/flex\/bin\/app-pkg build\/flex\/bin\/app\.elf/);
  });

  test("clean scripts of each build system", () => {
    assert.strictEqual(getBuildSystem("make").cleanTarget!(ctx), "export BOLOS_SDK=$(echo /opt/flex-secure-sdk) && make -C ./ clean_target");
    assert.strictEqual(getBuildSystem("make").cleanAll(ctx), "make -C ./ clean");
    assert.strictEqual(getBuildSystem("cmake").cleanTarget!(ctx), "cd ./ && rm -rf build/flex");
    assert.strictEqual(getBuildSystem("cmake").cleanAll(ctx), "cd ./ && rm -rf build");
    assert.strictEqual(getBuildSystem("cargo").cleanAll(ctx), "cd ./ && cargo clean ; rm -rf build");
  });

  test("only cargo updates the SDK and has no target clean", () => {
    assert.strictEqual(getBuildSystem("cargo").updateSdk!(ctx), "cd ./ && cargo update ledger_device_sdk");
    assert.strictEqual(getBuildSystem("cargo").cleanTarget, undefined);
    assert.strictEqual(getBuildSystem("make").updateSdk, undefined);
    assert.strictEqual(getBuildSystem("cmake").updateSdk, undefined);
  });
});
