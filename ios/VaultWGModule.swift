import ExpoModulesCore
import NetworkExtension

/// Main-app side of the WireGuard VPN.
///
/// Responsibilities:
///  * Manage the single shared `NETunnelProviderManager` profile for the app.
///  * Build the WireGuard wg-quick config string and pass it to the Packet
///    Tunnel Provider extension via `NETunnelProviderProtocol.providerConfiguration`.
///  * Observe `NEVPNStatusDidChange` and bridge the status to JS.
///
/// The actual tunnel work (WireGuardKit + wg-go) lives in the Packet Tunnel
/// Provider extension target, which the Expo config plugin adds to the
/// consumer's Xcode project (see ios/Tunnel/PacketTunnelProvider.swift).
public class VaultWGModule: Module {
  private var statusObserver: NSObjectProtocol?

  /// Bundle identifier of the Packet Tunnel Provider extension target.
  /// The Expo config plugin writes this into the main app's Info.plist under
  /// the key `VaultWGTunnelBundleIdentifier` so the main module doesn't need
  /// to be rebuilt when the consumer changes their app bundle id.
  private var providerBundleIdentifier: String {
    if let id = Bundle.main.object(forInfoDictionaryKey: "VaultWGTunnelBundleIdentifier") as? String,
       !id.isEmpty {
      return id
    }
    // Fallback: guess from main bundle id.
    let base = Bundle.main.bundleIdentifier ?? "com.app"
    return "\(base).tunnel"
  }

  public func definition() -> ModuleDefinition {
    Name("VaultWG")

    Events("onVpnStatusChange")

    OnCreate {
      self.startObservingVpnStatus()
    }

    OnDestroy {
      self.stopObservingVpnStatus()
    }

    // MARK: - Configure

    AsyncFunction("configureVpn") { (config: [String: Any], promise: Promise) in
      print("[VPN Native] configureVpn called")
      guard
        let privateKey = config["privateKey"] as? String,
        let serverPublicKey = config["serverPublicKey"] as? String,
        let endpoint = config["endpoint"] as? String,
        let address = config["address"] as? String,
        let allowedIPs = config["allowedIPs"] as? [String]
      else {
        promise.reject("ERR_BAD_CONFIG", "configureVpn: missing required fields")
        return
      }
      let dns = config["dns"] as? [String] ?? ["1.1.1.1"]
      let mtu = config["mtu"] as? Int
      let presharedKey = config["presharedKey"] as? String
      let keepalive = config["persistentKeepalive"] as? Int ?? 25

      let wgQuickConfig = self.buildWgQuickConfig(
        privateKey: privateKey,
        address: address,
        dns: dns,
        mtu: mtu,
        peerPublicKey: serverPublicKey,
        presharedKey: presharedKey,
        allowedIPs: allowedIPs,
        endpoint: endpoint,
        keepalive: keepalive
      )

      // Load (or create) the single shared tunnel profile.
      NETunnelProviderManager.loadAllFromPreferences { managers, error in
        if let error = error {
          print("[VPN Native] loadAllFromPreferences error: \(error.localizedDescription)")
          promise.reject("ERR_VPN_LOAD", error.localizedDescription)
          return
        }

        let manager = managers?.first ?? NETunnelProviderManager()

        let proto = NETunnelProviderProtocol()
        proto.providerBundleIdentifier = self.providerBundleIdentifier
        // serverAddress is cosmetic for WG (used by Settings UI); keep host-only.
        proto.serverAddress = endpoint.components(separatedBy: ":").first ?? endpoint
        proto.providerConfiguration = [
          "wgQuickConfig": wgQuickConfig
        ]
        // Route all traffic through the tunnel (iOS 14+).
        if #available(iOS 14.0, *) {
          proto.includeAllNetworks = false
          proto.excludeLocalNetworks = true
        }
        proto.disconnectOnSleep = false

        manager.protocolConfiguration = proto
        manager.localizedDescription = "Vault VPN"
        manager.isEnabled = true
        manager.isOnDemandEnabled = false

        manager.saveToPreferences { saveError in
          if let saveError = saveError {
            print("[VPN Native] saveToPreferences error: \(saveError.localizedDescription)")
            promise.reject("ERR_VPN_SAVE", saveError.localizedDescription)
            return
          }
          // Second load ensures protocolConfiguration is rehydrated before start.
          manager.loadFromPreferences { reloadError in
            if let reloadError = reloadError {
              promise.reject("ERR_VPN_RELOAD", reloadError.localizedDescription)
              return
            }
            print("[VPN Native] configureVpn complete — profile saved")
            promise.resolve(true)
          }
        }
      }
    }

    // MARK: - Start

    AsyncFunction("startVpn") { (promise: Promise) in
      print("[VPN Native] startVpn called")
      NETunnelProviderManager.loadAllFromPreferences { managers, error in
        if let error = error {
          promise.reject("ERR_VPN_LOAD", error.localizedDescription)
          return
        }
        guard let manager = managers?.first else {
          promise.reject("ERR_VPN_NO_PROFILE", "No VPN profile installed. Call configureVpn first.")
          return
        }
        do {
          try manager.connection.startVPNTunnel()
          print("[VPN Native] startVPNTunnel() called — status: \(self.mapStatus(manager.connection.status))")
          promise.resolve(true)
        } catch {
          print("[VPN Native] startVPNTunnel error: \(error.localizedDescription)")
          promise.reject("ERR_VPN_START", error.localizedDescription)
        }
      }
    }

    // MARK: - Stop

    Function("stopVpn") {
      print("[VPN Native] stopVpn called")
      NETunnelProviderManager.loadAllFromPreferences { managers, _ in
        managers?.first?.connection.stopVPNTunnel()
      }
    }

    // MARK: - Status

    Function("getVpnStatus") { () -> String in
      // Synchronous best-effort read. Returns "unknown" if no profile yet.
      let sema = DispatchSemaphore(value: 0)
      var result = "unknown"
      NETunnelProviderManager.loadAllFromPreferences { managers, _ in
        if let m = managers?.first {
          result = self.mapStatus(m.connection.status)
        } else {
          result = "disconnected"
        }
        sema.signal()
      }
      _ = sema.wait(timeout: .now() + 1.0)
      return result
    }

  }

  // MARK: - Observer

  private func startObservingVpnStatus() {
    print("[VPN Native] Registering NEVPNStatusDidChange observer")
    statusObserver = NotificationCenter.default.addObserver(
      forName: .NEVPNStatusDidChange,
      object: nil,
      queue: .main
    ) { [weak self] note in
      guard let self = self else { return }
      let connection = note.object as? NEVPNConnection
      let status = self.mapStatus(connection?.status ?? .invalid)
      print("[VPN Native] NEVPNStatusDidChange — status: \(status)")
      self.sendEvent("onVpnStatusChange", ["status": status])
    }
  }

  private func stopObservingVpnStatus() {
    if let observer = statusObserver {
      NotificationCenter.default.removeObserver(observer)
      statusObserver = nil
    }
  }

  // MARK: - Helpers

  private func mapStatus(_ status: NEVPNStatus) -> String {
    switch status {
    case .invalid:       return "invalid"
    case .disconnected:  return "disconnected"
    case .connecting:    return "connecting"
    case .connected:     return "connected"
    case .reasserting:   return "reconnecting"
    case .disconnecting: return "disconnecting"
    @unknown default:    return "unknown"
    }
  }

  /// Builds a wg-quick style config string. The Packet Tunnel Provider
  /// extension parses this via `TunnelConfiguration(fromWgQuickConfig:)`
  /// from WireGuardKit.
  private func buildWgQuickConfig(
    privateKey: String,
    address: String,
    dns: [String],
    mtu: Int?,
    peerPublicKey: String,
    presharedKey: String?,
    allowedIPs: [String],
    endpoint: String,
    keepalive: Int
  ) -> String {
    var lines: [String] = []
    lines.append("[Interface]")
    lines.append("PrivateKey = \(privateKey)")
    lines.append("Address = \(address)")
    if !dns.isEmpty {
      lines.append("DNS = \(dns.joined(separator: ", "))")
    }
    if let mtu = mtu {
      lines.append("MTU = \(mtu)")
    }
    lines.append("")
    lines.append("[Peer]")
    lines.append("PublicKey = \(peerPublicKey)")
    if let psk = presharedKey, !psk.isEmpty {
      lines.append("PresharedKey = \(psk)")
    }
    lines.append("AllowedIPs = \(allowedIPs.joined(separator: ", "))")
    lines.append("Endpoint = \(endpoint)")
    lines.append("PersistentKeepalive = \(keepalive)")
    return lines.joined(separator: "\n")
  }
}
