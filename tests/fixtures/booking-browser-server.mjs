import { createServer } from "node:http";
import { once } from "node:events";
import next from "next";

// Own the server process and ephemeral port so tests cannot connect to an existing deployment.
const hostname = "127.0.0.1";
const server = createServer();
server.listen(0, hostname);
await once(server, "listening");
const port = server.address().port;
process.env.AUTH_URL = `http://${hostname}:${port}`;
process.env.NEXT_PUBLIC_APP_URL = process.env.AUTH_URL;
const app = next({ dev: true, hostname, port, httpServer: server });
process.on("disconnect", () => process.exit());
await app.prepare();
server.on("request", app.getRequestHandler());
process.send({ url: `http://${hostname}:${port}` });
