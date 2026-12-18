import path from "node:path";
import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";

const direccion = process.env.INVENTARIO_GRPC ?? "localhost:50051";
const plazoMs = Number(process.env.TIMEOUT_MS ?? 2000);
const definicion = protoLoader.loadSync(path.join(__dirname, "../proto/inventario.proto"), {
  keepCase: true,
  defaults: true,
});
const paquete = grpc.loadPackageDefinition(definicion) as any;
const cupos = new paquete.cupos.Cupos(direccion, grpc.credentials.createInsecure());
const esperar = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function llamarUnaVez<T>(metodo: string, peticion: object): Promise<T> {
  return new Promise((resolve, reject) => {
    const deadline = new Date(Date.now() + plazoMs);
    cupos[metodo](peticion, { deadline }, (error: grpc.ServiceError | null, resultado: T) => {
      if (error) reject(error);
      else resolve(resultado);
    });
  });
}

export async function llamar<T>(metodo: string, peticion: object): Promise<T> {
  for (let intento = 1; intento <= 3; intento++) {
    try {
      return await llamarUnaVez<T>(metodo, peticion);
    } catch (error) {
      const codigo = (error as grpc.ServiceError).code;
      if (intento === 3 || (codigo !== grpc.status.UNAVAILABLE && codigo !== grpc.status.DEADLINE_EXCEEDED)) {
        throw error;
      }
      const tope = 200 * 2 ** (intento - 1);
      const demora = Math.round(tope / 2 + Math.random() * tope / 2);
      console.warn(`[despachos] ${metodo}: ${grpc.status[codigo]}, reintento ${intento + 1} en ${demora} ms`);
      await esperar(demora);
    }
  }
  throw new Error("No se pudo completar la llamada gRPC");
}

const HTTP_DE: Record<number, number> = {
  [grpc.status.INVALID_ARGUMENT]: 400,
  [grpc.status.NOT_FOUND]: 404,
  [grpc.status.FAILED_PRECONDITION]: 409,
  [grpc.status.ALREADY_EXISTS]: 422,
  [grpc.status.UNAVAILABLE]: 503,
  [grpc.status.DEADLINE_EXCEEDED]: 504,
};

export function aHttp(error: unknown): { status: number; cuerpo: { error: string; motivo: string } } {
  const e = error as grpc.ServiceError | null;
  if (!e || typeof e.code !== "number") {
    return { status: 500, cuerpo: { error: "ERROR_INTERNO", motivo: "No se pudo procesar la solicitud" } };
  }
  return {
    status: HTTP_DE[e.code] ?? 502,
    cuerpo: { error: grpc.status[e.code] ?? "ERROR_INTERNO", motivo: e.details || e.message },
  };
}
