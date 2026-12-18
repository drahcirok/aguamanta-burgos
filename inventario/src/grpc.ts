import path from "node:path";
import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";

interface SolicitudCupo { dia: string }
interface Cupo { dia: string; disponible: number }
interface SolicitudViajes { dia: string; cantidad: number; barrio: string; solicitante: string; clave_idempotencia: string }
interface ReservaViajes { dia: string; reservado: number; restante: number }

const esperar = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function iniciarGrpc(cupos: Map<string, number>, retardoMs: number): Promise<void> {
  const puerto = Number(process.env.GRPC_PORT ?? 50051);
  const definicion = protoLoader.loadSync(path.join(__dirname, "../proto/inventario.proto"), {
    keepCase: true,
    defaults: true,
  });
  const paquete = grpc.loadPackageDefinition(definicion) as any;
  const reservas = new Map<string, { dia: string; cantidad: number; barrio: string; solicitante: string; respuesta: ReservaViajes }>();

  function consultar(call: grpc.ServerUnaryCall<SolicitudCupo, Cupo>, callback: grpc.sendUnaryData<Cupo>) {
    const { dia } = call.request;
    const disponible = cupos.get(dia);
    if (disponible === undefined) {
      callback({ code: grpc.status.NOT_FOUND, details: `No existe el recurso ${dia}` });
      return;
    }
    callback(null, { dia, disponible });
  }

  async function reservar(call: grpc.ServerUnaryCall<SolicitudViajes, ReservaViajes>, callback: grpc.sendUnaryData<ReservaViajes>) {
    const { dia, cantidad, barrio, solicitante, clave_idempotencia: clave } = call.request;
    if (retardoMs > 0) await esperar(retardoMs);

    const previa = clave ? reservas.get(clave) : undefined;
    if (previa) {
      if (previa.dia !== dia || previa.cantidad !== cantidad || previa.barrio !== barrio || previa.solicitante !== solicitante) {
        callback({ code: grpc.status.ALREADY_EXISTS, details: "La clave ya fue usada con otros datos" });
        return;
      }
      callback(null, previa.respuesta);
      return;
    }
    if (!dia || !barrio || !solicitante || !Number.isInteger(cantidad) || cantidad <= 0) {
      callback({ code: grpc.status.INVALID_ARGUMENT, details: "Día, barrio y cantidad válida son obligatorios" });
      return;
    }
    const disponible = cupos.get(dia);
    if (disponible === undefined) {
      callback({ code: grpc.status.NOT_FOUND, details: `No existe el recurso ${dia}` });
      return;
    }
    if (cantidad > disponible) {
      callback({ code: grpc.status.FAILED_PRECONDITION, details: `Cupo insuficiente: ${disponible}` });
      return;
    }

    const respuesta = { dia, reservado: cantidad, restante: disponible - cantidad };
    cupos.set(dia, respuesta.restante);
    if (clave) reservas.set(clave, { dia, cantidad, barrio, solicitante, respuesta });
    console.log(`[cupos] ${dia}: ${cantidad} viajes reservados; quedan ${respuesta.restante}`);
    callback(null, respuesta);
  }

  const servidor = new grpc.Server();
  servidor.addService(paquete.cupos.Cupos.service, { Consultar: consultar, Reservar: reservar });
  return new Promise((resolve, reject) => {
    servidor.bindAsync(`0.0.0.0:${puerto}`, grpc.ServerCredentials.createInsecure(), (error) => {
      if (error) return reject(error);
      console.log(`[cupos] gRPC en ${puerto}`);
      resolve();
    });
  });
}
