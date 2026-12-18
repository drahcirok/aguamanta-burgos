const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const grpc = require('../pedidos/node_modules/@grpc/grpc-js');
const loader = require('../pedidos/node_modules/@grpc/proto-loader');
const { calcularDemanda } = require('../pedidos/dist/calculo');

const root = path.resolve(__dirname, '..');
const processes = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

function start(folder, env) {
  const child = spawn(process.execPath, ['dist/index.js'], {
    cwd: path.join(root, folder), env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.output = '';
  child.stdout.on('data', chunk => child.output += chunk);
  child.stderr.on('data', chunk => child.output += chunk);
  processes.push(child);
  return child;
}

async function waitReady(port, child) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(child.output);
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return; } catch {}
    await delay(50);
  }
  throw new Error('Servicio no inició: ' + child.output);
}

async function request(port, route, options = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, options);
  return { status: response.status, headers: response.headers, body: await response.json() };
}

function order(port, body, key) {
  return request(port, '/despachos', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(body) });
}

function rawReservation(port, body) {
  const definition = loader.loadSync(path.join(root, 'pedidos/proto/inventario.proto'), { keepCase: true, defaults: true });
  const pkg = grpc.loadPackageDefinition(definition);
  const client = new pkg.cupos.Cupos(`127.0.0.1:${port}`, grpc.credentials.createInsecure());
  return new Promise((resolve, reject) => client.Reservar(body, (error, data) => {
    client.close();
    if (error) reject(error); else resolve(data);
  }));
}

async function main() {
  assert.deepEqual(calcularDemanda('MiSistema', 1000, [{ id: 'SALA-A', cupo: 25 }, { id: 'SALA-B', cupo: 3 }, { id: 'SALA-C', cupo: 0 }]).recursos, [
    { id: 'SALA-A', solicitadas: 12293, atendidas: 12084, rechazadas: 209, diasSobredemanda: 66 },
    { id: 'SALA-B', solicitadas: 12076, atendidas: 2536, rechazadas: 9540, diasSobredemanda: 796 },
    { id: 'SALA-C', solicitadas: 12866, atendidas: 0, rechazadas: 12866, diasSobredemanda: 898 },
  ]);

  const [httpPort, internalPort, grpcPort] = await Promise.all([freePort(), freePort(), freePort()]);
  const inventario = start('inventario', { PORT: String(internalPort), GRPC_PORT: String(grpcPort), RETARDO_MS: '300' });
  await waitReady(internalPort, inventario);
  const pedidos = start('pedidos', { PORT: String(httpPort), INVENTARIO_GRPC: `127.0.0.1:${grpcPort}` });
  await waitReady(httpPort, pedidos);

  assert.deepEqual((await request(httpPort, '/health')).body, { status: 'ok', servicio: 'despachos', sistema: 'AquaMantaBurgos', rev: 'TGA-7' });
  assert.equal((await request(httpPort, '/cupos/LUNES')).body.disponible, 30);
  assert.equal((await request(httpPort, '/cupos/NO-EXISTE')).status, 404);
  const data = { dia: 'LUNES', cantidad: 1, barrio: 'Tarqui', solicitante: 'Ana' };
  const created = await order(httpPort, data, 'clave-001');
  assert.equal(created.status, 201);
  assert.ok(created.body.id);
  assert.equal((await request(httpPort, '/cupos/LUNES')).body.disponible, 29);
  assert.equal((await order(httpPort, { ...data, cantidad: 0 }, 'vacia')).status, 400);
  assert.equal((await order(httpPort, { ...data, barrio: 'Otro', dia: 'NO-EXISTE' }, 'no-existe')).status, 404);
  assert.equal((await order(httpPort, { ...data, barrio: 'Otro', dia: 'MIERCOLES' }, 'sin-cupo')).status, 409);
  assert.equal((await order(httpPort, { ...data, cantidad: 2 }, 'regla')).body.error, 'REGLA_NEGOCIO');
  const replay = await order(httpPort, data, 'clave-001');
  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get('Idempotent-Replayed'), 'true');
  assert.equal(replay.body.id, created.body.id);
  assert.equal((await request(httpPort, '/cupos/LUNES')).body.disponible, 29);
  assert.equal((await order(httpPort, { ...data, cantidad: 2 }, 'clave-001')).body.error, 'CLAVE_REUTILIZADA');
  const report = await request(httpPort, '/reporte?n=50000');
  assert.equal(report.status, 200);
  assert.equal(report.body.registros, 50000);
  assert.deepEqual(report.body.recursos.map(r => r.id), ['LUNES', 'MARTES', 'MIERCOLES']);
  assert.equal((await request(httpPort, '/cupos/JUEVES')).body.disponible, 12);
  assert.equal((await order(httpPort, { ...data, dia: 'JUEVES', cantidad: 2, barrio: 'Jaramijo' }, 'propio')).status, 201);
  assert.equal((await request(httpPort, '/cupos/JUEVES')).body.disponible, 10);
  assert.equal((await order(httpPort, { ...data, dia: 'FERIADO', barrio: 'Centro' }, 'propio-0')).status, 409);

  const duplicado = { ...data, dia: 'VIERNES', barrio: 'Los Esteros' };
  const primero = order(httpPort, duplicado, 'en-curso');
  await delay(60);
  assert.equal((await order(httpPort, duplicado, 'en-curso')).body.error, 'CLAVE_EN_CURSO');
  assert.equal((await primero).status, 201);

  const doble = { ...data, dia: 'SABADO', cantidad: 2, barrio: 'San Mateo' };
  const simultaneos = await Promise.all([order(httpPort, doble, 'barrio-1'), order(httpPort, doble, 'barrio-2')]);
  assert.deepEqual(simultaneos.map(x => x.status).sort(), [201, 422]);
  assert.equal((await request(httpPort, '/cupos/SABADO')).body.disponible, 3);

  await rawReservation(grpcPort, { dia: 'MARTES', cantidad: 1, barrio: 'Lomas', solicitante: 'Ana', clave_idempotencia: 'directa' });
  const conflicting = await order(httpPort, { dia: 'MARTES', cantidad: 2, barrio: 'Lomas', solicitante: 'Ana' }, 'directa');
  assert.equal(conflicting.status, 422);
  assert.equal(conflicting.body.error, 'ALREADY_EXISTS');
  assert.equal((await request(httpPort, '/cupos/MARTES')).body.disponible, 3);

  const a = await request(httpPort, '/reporte?n=1000');
  const b = await request(httpPort, '/reporte?n=1000');
  assert.deepEqual(a.body.recursos, b.body.recursos);
  const large = request(httpPort, '/reporte?n=5000000');
  await delay(100);
  const healthStart = Date.now();
  assert.equal((await request(httpPort, '/health')).status, 200);
  assert.ok(Date.now() - healthStart < 1000, 'health bloqueado por el reporte');
  assert.equal((await large).body.registros, 5000000);

  const fastPort = await freePort();
  const fastPedidos = start('pedidos', { PORT: String(fastPort), INVENTARIO_GRPC: `127.0.0.1:${grpcPort}`, TIMEOUT_MS: '50' });
  await waitReady(fastPort, fastPedidos);
  const timed = await order(fastPort, { ...data, barrio: 'Cuba' }, 'timeout');
  assert.equal(timed.status, 504);
  assert.equal(timed.body.error, 'DEADLINE_EXCEEDED');
  await delay(400);
  assert.equal((await request(httpPort, '/cupos/LUNES')).body.disponible, 28);

  inventario.kill();
  await new Promise(resolve => inventario.once('exit', resolve));
  assert.equal((await request(httpPort, '/health')).status, 200);
  const unavailable = await order(httpPort, { ...data, barrio: 'Urdesa' }, 'sin-interno');
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.body.error, 'UNAVAILABLE');
  console.log('Pruebas de cupos, reglas, idempotencia, concurrencia, reporte y fallos: correctas.');
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  for (const child of processes) if (child.exitCode === null) child.kill();
});
