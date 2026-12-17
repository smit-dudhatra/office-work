import path from 'node:path';
import { buildApp } from './app.ts';
import { cliOverrides, loadConfig, loadEnvFiles } from './config.ts';

const envFiles = loadEnvFiles();
const config = loadConfig({ ...process.env, ...cliOverrides() });
const app = await buildApp(config);
app.log.info({ envFiles: envFiles.map((file) => path.relative(process.cwd(), file)), brokers: config.brokers }, 'configuration loaded');

await app.listen({ host: config.host, port: config.port });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
        app.log.info(`${signal}: shutting down`);
        app.close().then(() => process.exit(0), () => process.exit(1));
    });
}
