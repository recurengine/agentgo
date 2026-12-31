Pod::Spec.new do |s|
  s.name           = 'RelayCompression'
  s.version        = '0.1.0'
  s.summary        = 'Native Zstandard payload compression for AgentGo relay frames.'
  s.description    = 'Compresses and decompresses sealed relay payloads with libzstd.'
  s.author         = ''
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = {
    :ios => '16.4'
  }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "*.{h,m,mm,swift,c}"
  s.public_header_files = "*.h"
  s.private_header_files = "../native/*.h"
end
