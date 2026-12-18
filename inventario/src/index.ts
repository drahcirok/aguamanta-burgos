import express from "express";
import { iniciarGrpc } from "./grpc";

const PORT = Number(process.env.PORT ?? 3001);
const RETARDO_MS = Number(process.env.RETARDO_MS ?? 0);

const cupos = new Map<string, number>([
  ["LUNES", 30],
  ["MARTES", 4],
  ["MIERCOLES", 0],
  ["JUEVES", 12],
  ["VIERNES", 10],
  ["SABADO", 5],
  ["DOMINGO", 3],
  ["FERIADO", 0],
]);

const app = express();
app.get("/health", (_req, res) => {
  res.json({ status: "ok", servicio: "cupos", sistema: "AquaMantaBurgos" });
});

iniciarGrpc(cupos, RETARDO_MS)
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`[cupos] HTTP en ${PORT}; retardo ${RETARDO_MS} ms`);
    });
  })
  .catch((error: unknown) => {
    console.error("No se pudo iniciar el servicio de cupos:", error);
    process.exitCode = 1;
  });
