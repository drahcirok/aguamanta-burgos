import express, { ErrorRequestHandler, Request, Response } from "express";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { aHttp, llamar } from "./inventario-grpc";

const SISTEMA = "AquaMantaBurgos";
const PORT = Number(process.env.PORT ?? 3000);
const REPORTE_N = 25_000_000;
const recursosReporte = [
  { id: "LUNES", cupo: 30 },
  { id: "MARTES", cupo: 4 },
  { id: "MIERCOLES", cupo: 0 },
];

interface Solicitud { dia: string; cantidad: number; barrio: string; solicitante: string }
interface Despacho extends Solicitud { id: string; creadoEn: string }

const despachos: Despacho[] = [];
const porClave = new Map<string, Despacho>();
const clavesEnProceso = new Set<string>();
const viajesPorBarrio = new Map<string, number>();
const colasBarrio = new Map<string, Promise<void>>();
const app = express();
app.use(express.json());

const barrioNormalizado = (barrio: string) => barrio.normalize("NFC").toLocaleLowerCase("es");

async function enTurnoDeBarrio<T>(barrio: string, trabajo: () => Promise<T>): Promise<T> {
  const anterior = colasBarrio.get(barrio) ?? Promise.resolve();
  let liberar!: () => void;
  const terminado = new Promise<void>((resolve) => { liberar = resolve; });
  const turno = anterior.then(() => terminado);
  colasBarrio.set(barrio, turno);
  await anterior;
  try {
    return await trabajo();
  } finally {
    liberar();
    if (colasBarrio.get(barrio) === turno) colasBarrio.delete(barrio);
  }
}

app.get("/health", (_req, res) => {
  res.json({ status: "ok", servicio: "despachos", sistema: SISTEMA, rev: "TGA-7" });
});

app.get("/cupos/:id", async (req: Request<{id: string}>, res: Response) => {
  try {
    const resultado = await llamar<{ dia: string; disponible: number }>("Consultar", { dia: req.params.id.toUpperCase() });
    res.json(resultado);
  } catch (error) {
    const { status, cuerpo } = aHttp(error);
    res.status(status).json(cuerpo);
  }
});

app.get("/despachos", (_req, res) => res.json(despachos));

app.post("/despachos", async (req: Request, res: Response) => {
  const { dia, cantidad, barrio, solicitante } = req.body ?? {};
  if (typeof dia !== "string" || !dia.trim() || typeof barrio !== "string" || !barrio.trim() ||
      typeof solicitante !== "string" || !solicitante.trim() || typeof cantidad !== "number" ||
      !Number.isInteger(cantidad) || cantidad <= 0 || cantidad > 2147483647) {
    res.status(400).json({ error: "DATOS_INVALIDOS", motivo: "Día, barrio, solicitante y cantidad entera mayor que 0 son obligatorios" });
    return;
  }

  const solicitud: Solicitud = {
    dia: dia.trim().toUpperCase(), cantidad, barrio: barrio.trim().normalize("NFC"), solicitante: solicitante.trim().normalize("NFC"),
  };
  const clave = req.get("Idempotency-Key")?.trim() || randomUUID();
  const previo = porClave.get(clave);
  if (previo) {
    if (previo.dia !== solicitud.dia || previo.cantidad !== solicitud.cantidad ||
        previo.barrio !== solicitud.barrio || previo.solicitante !== solicitud.solicitante) {
      res.status(422).json({ error: "CLAVE_REUTILIZADA", motivo: "La clave ya se usó con otros datos" });
      return;
    }
    res.set("Idempotent-Replayed", "true").status(201).json(previo);
    return;
  }
  if (clavesEnProceso.has(clave)) {
    res.status(409).json({ error: "CLAVE_EN_CURSO", motivo: "La solicitud de esta clave sigue en proceso" });
    return;
  }
  clavesEnProceso.add(clave);

  try {
    await enTurnoDeBarrio(barrioNormalizado(solicitud.barrio), async () => {
      const barrioClave = barrioNormalizado(solicitud.barrio);
      const asignados = viajesPorBarrio.get(barrioClave) ?? 0;
      if (asignados + solicitud.cantidad > 2) {
        res.status(422).json({ error: "REGLA_NEGOCIO", motivo: "Un barrio puede recibir como máximo 2 viajes en total" });
        return;
      }

      await llamar("Reservar", { ...solicitud, clave_idempotencia: clave });
      const despacho: Despacho = { id: randomUUID(), ...solicitud, creadoEn: new Date().toISOString() };
      despachos.push(despacho);
      porClave.set(clave, despacho);
      viajesPorBarrio.set(barrioClave, asignados + solicitud.cantidad);
      res.status(201).json(despacho);
    });
  } catch (error) {
    const { status, cuerpo } = aHttp(error);
    console.error(`[despachos] ${cuerpo.error}: ${cuerpo.motivo}`);
    res.status(status).json(cuerpo);
  } finally {
    clavesEnProceso.delete(clave);
  }
});

app.get("/reporte", async (req: Request, res: Response) => {
  const n = req.query.n === undefined ? REPORTE_N : Number(req.query.n);
  if (!Number.isSafeInteger(n) || n <= 0 || n > 50_000_000) {
    res.status(400).json({ error: "DATOS_INVALIDOS", motivo: "n debe ser un entero entre 1 y 50000000" });
    return;
  }
  const inicio = performance.now();
  try {
    const resultado = await new Promise<object>((resolve, reject) => {
      const worker = new Worker(path.join(__dirname, "worker-reporte.js"), { workerData: { nombre: SISTEMA, n, recursos: recursosReporte } });
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", (code) => { if (code !== 0) reject(new Error(`Worker terminó con código ${code}`)); });
    });
    res.json({ ...resultado, duracionMs: Math.round(performance.now() - inicio) });
  } catch (error) {
    console.error("[despachos] error del reporte", error);
    res.status(500).json({ error: "ERROR_INTERNO", motivo: "No se pudo calcular el reporte" });
  }
});

const errorJson: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof SyntaxError && "body" in error) {
    res.status(400).json({ error: "DATOS_INVALIDOS", motivo: "El cuerpo debe ser JSON válido" });
    return;
  }
  console.error("[despachos] error HTTP", error);
  res.status(500).json({ error: "ERROR_INTERNO", motivo: "No se pudo procesar la solicitud" });
};
app.use(errorJson);

app.listen(PORT, "0.0.0.0", () => console.log(`[despachos] HTTP en ${PORT}; cupos en ${process.env.INVENTARIO_GRPC ?? "localhost:50051"}`));
