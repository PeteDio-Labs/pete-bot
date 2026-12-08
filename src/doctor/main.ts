/** media-doctor process. `bun run build:doctor-binary`. Binds 127.0.0.1 only; lab-agent calls it. */
import { createDoctorHandler } from './server.js';
import { doctorTools } from './doctor.js';

const env = process.env;
const token = env.DOCTOR_TOKEN ?? '';
const tracerrToken = env.DOCTOR_TRACERR_TOKEN ?? '';
const port = Number(env.DOCTOR_PORT ?? '8241');
if (token.trim() !== token || tracerrToken.trim() !== tracerrToken || token.length < 32 || tracerrToken.length < 32 || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(JSON.stringify({ msg: 'media-doctor refused to start', error: 'set DOCTOR_TOKEN and DOCTOR_TRACERR_TOKEN (32+ characters, no whitespace) and a valid DOCTOR_PORT' }));
  process.exit(1);
}
const tools = doctorTools({ baseUrl: env.DOCTOR_TRACERR_URL ?? 'http://192.168.50.237:8237', token: tracerrToken });
// idleTimeout is above tracerr's 40 s read limit, so a slow stack still gets its answer.
Bun.serve({ hostname: '127.0.0.1', port, idleTimeout: 60, maxRequestBodySize: 4096, fetch: createDoctorHandler({ token, tools }) });
console.log(JSON.stringify({ msg: 'media-doctor listening', port, checks: [...tools.keys()] }));
