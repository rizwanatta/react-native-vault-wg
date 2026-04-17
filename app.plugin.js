// Config plugin entrypoint. Expo looks for this file when the consumer
// lists "react-native-vault-wg" in their app.json "plugins" array.
module.exports = require('./plugin/build/withVaultWG').default;
