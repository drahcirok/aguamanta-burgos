import { parentPort, workerData } from "node:worker_threads";
import { calcularDemanda, Recurso } from "./calculo";

const { nombre, n, recursos } = workerData as { nombre: string; n: number; recursos: Recurso[] };
parentPort?.postMessage(calcularDemanda(nombre, n, recursos));
