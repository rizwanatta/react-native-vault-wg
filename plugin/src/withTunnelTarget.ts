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
    void mainTargetName;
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

    // 2d. Embed the extension into the main app's Copy Files phase (PlugIns)
    ensureEmbedExtensionsPhase(pbx, mainTargetName, target.uuid, targetName);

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

    return cfg;
  });

  return config;
};

// ────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────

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
 * Ensures the main app target has a "Embed App Extensions" copy-files build
 * phase and that our tunnel target is listed there.
 */
function ensureEmbedExtensionsPhase(
  pbx: any,
  mainTargetName: string,
  tunnelTargetUuid: string,
  tunnelTargetName: string,
) {
  const mainTarget = pbx.pbxTargetByName(mainTargetName);
  if (!mainTarget) {
    throw new Error(
      `[react-native-vault-wg] Main app target "${mainTargetName}" not found`,
    );
  }

  // 1) Add a PBXTargetDependency so the main app builds the extension first
  pbx.addTargetDependency(mainTarget.uuid, [tunnelTargetUuid]);

  // 2) Add a Copy Files build phase of type PlugIns
  void tunnelTargetName;
  const copyPhase = pbx.addBuildPhase(
    [],
    "PBXCopyFilesBuildPhase",
    { name: "Embed App Extensions" },
    mainTarget.uuid,
  );

  // Set subfolder to 13 (PlugIns) and run on install
  const phaseKey = copyPhase.uuid;
  const phases = pbx.hash.project.objects.PBXCopyFilesBuildPhase;
  if (phases && phases[phaseKey]) {
    phases[phaseKey].dstPath = `""`;
    phases[phaseKey].dstSubfolderSpec = 13;
    phases[phaseKey].name = `"Embed App Extensions"`;
    phases[phaseKey].runOnlyForDeploymentPostprocessing = 0;
  }

  // 3) Add the tunnel target's product (the .appex) to the copy phase as a file
  const productRef = pbx.pbxNativeTargetSection()[tunnelTargetUuid]?.productReference;
  if (productRef) {
    // Build a PBXBuildFile that references the .appex product with
    // ATTRIBUTES=(RemoveHeadersOnCopy,) per Xcode's embed convention.
    const buildFileUuid = pbx.generateUuid();
    pbx.hash.project.objects.PBXBuildFile =
      pbx.hash.project.objects.PBXBuildFile || {};
    pbx.hash.project.objects.PBXBuildFile[buildFileUuid] = {
      isa: "PBXBuildFile",
      fileRef: productRef,
      fileRef_comment: `${tunnelTargetName}.appex`,
      settings: {
        ATTRIBUTES: ["RemoveHeadersOnCopy"],
      },
    };
    pbx.hash.project.objects.PBXBuildFile[`${buildFileUuid}_comment`] =
      `${tunnelTargetName}.appex in Embed App Extensions`;

    const phase = phases[phaseKey];
    if (phase) {
      phase.files = phase.files || [];
      phase.files.push({
        value: buildFileUuid,
        comment: `${tunnelTargetName}.appex in Embed App Extensions`,
      });
    }
  }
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
