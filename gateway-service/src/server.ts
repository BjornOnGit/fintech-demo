import { createApp } from './app';
import { ConfigError, loadConfig, type Config } from './config';

function main(): void {
  let config: Config;

  try {
    // The shared root .env names this service's port GATEWAY_PORT, while the loader reads PORT.
    // An explicit PORT in the environment still wins.
    config = loadConfig({ PORT: process.env.GATEWAY_PORT, ...process.env });
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      process.exit(1);
    }

    throw error;
  }

  createApp().listen(config.port, (error?: Error) => {
    if (error) {
      console.error(`gateway-service could not listen on port ${config.port}: ${error.message}`);
      process.exit(1);
    }

    console.log(`gateway-service listening on port ${config.port}`);
  });
}

main();