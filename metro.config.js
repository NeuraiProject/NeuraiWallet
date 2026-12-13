const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');
const path = require('path');

const resolveAliases = {
  // Metro only matches the "react-native" export condition; the library's
  // "./react-native" subpath declares only "import", so point Metro straight at
  // the built file to avoid an unresolved-module error at bundle time.
  '@neuraiproject/neurai-sign-esp32/react-native': path.join(
    __dirname,
    'node_modules/@neuraiproject/neurai-sign-esp32/dist/react-native.js',
  ),
};

/**
 * Metro configuration
 * https://reactnative.dev/docs/metro
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
const config = {
  resolver: {
    extraNodeModules: {
      stream: require.resolve('stream-browserify'),
      crypto: require.resolve('crypto-browserify'),
    },
    resolveRequest: (context, moduleName, platform) => {
      if (resolveAliases[moduleName])
        return {
          type: 'sourceFile',
          filePath: resolveAliases[moduleName],
        };

      // Fall back to default resolution
      return context.resolveRequest(context, moduleName, platform);
    },
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
