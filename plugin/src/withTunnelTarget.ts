import {
  ConfigPlugin,
  withDangerousMod,
  withXcodeProject,
} from "@expo/config-plugins";
import * as fs from "fs";
import * as path from "path";

import type { ResolvedOptions } from "./types";

/**
 * Adds a Packet Tunnel Provider app-extension target to the consumer's
 * generated Xcode project on every `expo prebuild`.
 *
 * Responsibilities:
 *  1. Copy PacketTunnelProvider.swift / Info.plist / .entitlements from
 *     this package's `ios/Tunnel/` into the consumer's `ios/<targetName>/`.
 *  2. Add a PBXNativeTarget of product type app-extension with the three
 *     files in its build phases.
 *  3. Set Debug + Release build settings (bundle id, team, info plist path,
 *     entitlements path, deployment target, Swift version).
 *  4. Embed the extension in the main app via a PBXCopyFilesBuildPhase.
 *  5. Add a remote Swift Package reference to WireGuardKit and link
 *     the `WireGuardKit` product into the extension target.
 */
export const withTunnelTarget: ConfigPlugin<ResolvedOptions> = (
  config,
  options,
) => {
  // Step 1: materialize the extension's source files into the consumer's ios/ tree
  config = withDangerousMod(config, [
    "ios",
    async (cfg) => {
      const projectRoot = cfg.modRequest.platformProjectRoot; // <consumer>/ios
      const targetDir = path.join(projectRoot, options.tunnelTargetName);
      fs.mkdirSync(targetDir, { recursive: true });

      const srcDir = path.join(__dirname, "..", "..", "ios", "Tunnel");
      const filesToCopy = [
        "PacketTunnelProvider.swift",
        "Info.plist",
        "WireGuardTunnel.entitlements",
      ];
      for (const file of filesToCopy) {
        const from = path.join(srcDir, file);
        const to = path.join(targetDir, file);
        fs.copyFileSync(from, to);
      }
      return cfg;
    },
  ]);

  // Step 2: surgically add the target to the .pbxproj
  config = withXcodeProject(config, (cfg) => {
    const pbx = cfg.modResults as any;
    const targetName = options.tunnelTargetName;

    // Skip if the target already exists (re-running prebuild without --clean)
    const existingTarget = pbx.pbxTargetByName(targetName);
    if (existingTarget) {
      return cfg;
    }

    const mainTargetName = cfg.modRequest.projectName!; // app target name
    const teamId =
      (cfg.ios as any)?.appleTeamId ||
      readTeamIdFromMainTarget(pbx);

    // 2a. Create a PBXGroup under the project with the source files
    const tunnelGroup = pbx.addPbxGroup(
      [
        "PacketTunnelProvider.swift",
        "Info.plist",
        "WireGuardTunnel.entitlements",
      ],
      targetName,
      targetName,
    );

    // Attach under Main group (project root), not inside main app group.
    const mainGroupKey = pbx.getFirstProject().firstProject.mainGroup;
    pbx.addToPbxGroup(tunnelGroup.uuid, mainGroupKey);

    // 2b. Add the native target
    const target = pbx.addTarget(
      targetName,
      "app_extension",
      targetName,
      options.tunnelBundleIdentifier,
    );

    // 2c. Attach build phases
    pbx.addBuildPhase(
      ["PacketTunnelProvider.swift"],
      "PBXSourcesBuildPhase",
      "Sources",
      target.uuid,
    );
    pbx.addBuildPhase(
      [],
      "PBXResourcesBuildPhase",
      "Resources",
      target.uuid,
    );
    pbx.addBuildPhase(
      [],
      "PBXFrameworksBuildPhase",
      "Frameworks",
      target.uuid,
    );

    // 2d. Target dependency main→tunnel. xcode.addTarget already created a
    // "Copy Files" PBXCopyFilesBuildPhase (dstSubfolderSpec=13, the .appex
    // added) on the main target for us — do NOT add another embed phase or
    // Xcode throws "Unexpected duplicate tasks" at build time.
    const mainTarget = pbx.pbxTargetByName(mainTargetName);
    if (mainTarget) {
      pbx.addTargetDependency(mainTarget.uuid, [target.uuid]);
    }

    // 2e. Set per-configuration build settings for the new target
    const xcObjs = pbx.pbxXCBuildConfigurationSection();
    for (const configKey of Object.keys(xcObjs)) {
      const configObj = xcObjs[configKey];
      if (!configObj || typeof configObj !== "object") continue;
      if (configObj.name !== "Debug" && configObj.name !== "Release") continue;

      // Only touch configs that belong to our new target's XCConfigurationList.
      if (!isConfigForTarget(pbx, configKey, target.uuid)) continue;

      const settings = configObj.buildSettings || {};
      settings.PRODUCT_BUNDLE_IDENTIFIER = options.tunnelBundleIdentifier;
      settings.PRODUCT_NAME = `"${targetName}"`;
      settings.INFOPLIST_FILE = `"${targetName}/Info.plist"`;
      settings.CODE_SIGN_ENTITLEMENTS = `"${targetName}/WireGuardTunnel.entitlements"`;
      settings.IPHONEOS_DEPLOYMENT_TARGET = "15.1";
      settings.SWIFT_VERSION = "5.0";
      settings.TARGETED_DEVICE_FAMILY = `"1,2"`;
      settings.LD_RUNPATH_SEARCH_PATHS = `"$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks"`;
      settings.SKIP_INSTALL = "YES";
      settings.CLANG_ENABLE_MODULES = "YES";
      settings.CODE_SIGN_STYLE = "Automatic";
      // Xcode 15+ explicit modules cannot resolve the internal WireGuardKitC /
      // WireGuardKitGo targets inside wireguard-apple's SPM package. Force the
      // legacy implicit-modules build for this target so the `import
      // WireGuardKitC` / `WireGuardKitGo` statements in WireGuardKit resolve.
      settings.SWIFT_ENABLE_EXPLICIT_MODULES = "NO";
      settings.CLANG_ENABLE_EXPLICIT_MODULES = "NO";
      settings._EXPERIMENTAL_SWIFT_EXPLICIT_MODULES = "NO";
      if (teamId) settings.DEVELOPMENT_TEAM = teamId;
      configObj.buildSettings = settings;
    }

    // 2f. Add WireGuardKit SPM reference + product dependency on our target
    addWireGuardKitSPM(
      pbx,
      target.uuid,
      options.wireguardKitRepo,
      options.wireguardKitRequirement,
    );

    // 2g. Disable explicit modules at PROJECT level so WireGuardKit's SPM
    // build (a sub-project) inherits the setting. Xcode 15+ explicit modules
    // can't resolve WireGuardKitC / WireGuardKitGo module deps at scan time.
    disableExplicitModulesAtProjectLevel(pbx);

    return cfg;
  });

  return config;
};

// ────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────

function disableExplicitModulesAtProjectLevel(pbx: any): void {
  const rootProject = pbx.getFirstProject().firstProject;
  const listKey = rootProject.buildConfigurationList;
  const lists = pbx.pbxXCConfigurationList();
  const list = lists[listKey];
  if (!list || typeof list !== "object") return;
  const configKeys: string[] = (list.buildConfigurations || []).map(
    (c: any) => c.value,
  );
  const configs = pbx.pbxXCBuildConfigurationSection();
  for (const key of configKeys) {
    const c = configs[key];
    if (!c || typeof c !== "object") continue;
    c.buildSettings = c.buildSettings || {};
    c.buildSettings.SWIFT_ENABLE_EXPLICIT_MODULES = "NO";
    c.buildSettings.CLANG_ENABLE_EXPLICIT_MODULES = "NO";
    c.buildSettings._EXPERIMENTAL_SWIFT_EXPLICIT_MODULES = "NO";
  }
}

function readTeamIdFromMainTarget(pbx: any): string | undefined {
  const configs = pbx.pbxXCBuildConfigurationSection();
  for (const key of Object.keys(configs)) {
    const c = configs[key];
    if (c && typeof c === "object" && c.buildSettings?.DEVELOPMENT_TEAM) {
      const stripped = String(c.buildSettings.DEVELOPMENT_TEAM).replace(
        /^"|"$/g,
        "",
      );
      if (stripped) return stripped;
    }
  }
  return undefined;
}

function isConfigForTarget(
  pbx: any,
  configKey: string,
  targetUuid: string,
): boolean {
  const targets = pbx.pbxNativeTargetSection();
  const target = targets[targetUuid];
  if (!target || typeof target !== "object") return false;
  const listKey = target.buildConfigurationList;
  const lists = pbx.pbxXCConfigurationList();
  const list = lists[listKey];
  if (!list || typeof list !== "object") return false;
  return (list.buildConfigurations || []).some(
    (c: any) => c.value === configKey,
  );
}

/**
 * Adds a remote Swift Package reference pointing at WireGuardKit and wires
 * the `WireGuardKit` product into the extension target.
 */
function addWireGuardKitSPM(
  pbx: any,
  targetUuid: string,
  repo: string,
  requirement: { kind: string; value: string },
) {
  const objects = pbx.hash.project.objects;

  // Create XCRemoteSwiftPackageReference
  const pkgRefUuid = pbx.generateUuid();
  objects.XCRemoteSwiftPackageReference =
    objects.XCRemoteSwiftPackageReference || {};
  const requirementObj: Record<string, string> = {};
  if (requirement.kind === "branch") {
    requirementObj.kind = "branch";
    requirementObj.branch = requirement.value;
  } else if (requirement.kind === "exactVersion") {
    requirementObj.kind = "exactVersion";
    requirementObj.version = requirement.value;
  } else {
    requirementObj.kind = "upToNextMajorVersion";
    requirementObj.minimumVersion = requirement.value;
  }
  objects.XCRemoteSwiftPackageReference[pkgRefUuid] = {
    isa: "XCRemoteSwiftPackageReference",
    repositoryURL: `"${repo}"`,
    requirement: requirementObj,
  };
  objects.XCRemoteSwiftPackageReference[`${pkgRefUuid}_comment`] =
    'XCRemoteSwiftPackageReference "wireguard-apple"';

  // Attach the package reference to the project
  const rootProject = pbx.getFirstProject().firstProject;
  rootProject.packageReferences = rootProject.packageReferences || [];
  rootProject.packageReferences.push({
    value: pkgRefUuid,
    comment: 'XCRemoteSwiftPackageReference "wireguard-apple"',
  });

  // Create XCSwiftPackageProductDependency for the WireGuardKit product
  const productDepUuid = pbx.generateUuid();
  objects.XCSwiftPackageProductDependency =
    objects.XCSwiftPackageProductDependency || {};
  objects.XCSwiftPackageProductDependency[productDepUuid] = {
    isa: "XCSwiftPackageProductDependency",
    package: pkgRefUuid,
    package_comment: 'XCRemoteSwiftPackageReference "wireguard-apple"',
    productName: "WireGuardKit",
  };
  objects.XCSwiftPackageProductDependency[`${productDepUuid}_comment`] =
    "WireGuardKit";

  // Attach the product dependency to the target
  const target = pbx.pbxNativeTargetSection()[targetUuid];
  if (target && typeof target === "object") {
    target.packageProductDependencies = target.packageProductDependencies || [];
    target.packageProductDependencies.push({
      value: productDepUuid,
      comment: "WireGuardKit",
    });
  }

  // Also add a PBXBuildFile + link against the product in Frameworks phase
  const buildFileUuid = pbx.generateUuid();
  objects.PBXBuildFile = objects.PBXBuildFile || {};
  objects.PBXBuildFile[buildFileUuid] = {
    isa: "PBXBuildFile",
    productRef: productDepUuid,
    productRef_comment: "WireGuardKit",
  };
  objects.PBXBuildFile[`${buildFileUuid}_comment`] =
    "WireGuardKit in Frameworks";

  // Find the Frameworks build phase for this target and append
  const frameworksPhaseKey = findFrameworksPhaseForTarget(pbx, targetUuid);
  if (frameworksPhaseKey) {
    const phase = objects.PBXFrameworksBuildPhase[frameworksPhaseKey];
    if (phase && typeof phase === "object") {
      phase.files = phase.files || [];
      phase.files.push({
        value: buildFileUuid,
        comment: "WireGuardKit in Frameworks",
      });
    }
  }
}

function findFrameworksPhaseForTarget(
  pbx: any,
  targetUuid: string,
): string | null {
  const target = pbx.pbxNativeTargetSection()[targetUuid];
  if (!target || typeof target !== "object") return null;
  const phases = target.buildPhases || [];
  const frameworksPhases =
    pbx.hash.project.objects.PBXFrameworksBuildPhase || {};
  for (const p of phases) {
    if (frameworksPhases[p.value]) return p.value;
  }
  return null;
}
