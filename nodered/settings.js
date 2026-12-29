// Réglages Node-RED du projet. Les adresses et mots de passe viennent de ../.env.
module.exports = {
  flowFile: 'flows.json',
  flowFilePretty: true,
  // flows_cred.json ne contient que des noms de variables (${MQTT_USER}), rien de secret.
  credentialSecret: false,
  uiPort: process.env.PORT || 1881,
  // L'éditeur n'a pas de mot de passe : accessible seulement depuis ce PC.
  uiHost: '127.0.0.1',
  // Garde l'alerte en cours sur disque : un redémarrage ne doit pas éteindre l'alarme.
  contextStorage: {
    default: { module: 'localfilesystem', config: { flushInterval: 1 } },
  },
  logging: { console: { level: 'info', metrics: false, audit: false } },
};
