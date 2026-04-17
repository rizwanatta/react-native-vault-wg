require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'VaultWG'
  s.version        = package['version']
  s.summary        = package['description']
  s.description    = package['description']
  s.license        = package['license']
  s.author         = package['author']
  s.homepage       = 'https://github.com/rizwanatta/react-native-vault-wg'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: 'https://github.com/rizwanatta/react-native-vault-wg.git', tag: s.version.to_s }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  # Only include the main-app side sources. The Packet Tunnel Provider
  # extension sources live under ios/Tunnel/ and are added to a separate
  # Xcode target by the Expo config plugin, NOT to this pod.
  s.source_files = 'ios/*.{h,m,mm,swift}'
end
