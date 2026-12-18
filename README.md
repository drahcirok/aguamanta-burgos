# AquaMantaBurgos

Sistema de asignación de viajes de tanqueros para barrios de Manta. El servicio público de despachos ofrece una API REST y consulta al servicio interno de cupos por gRPC.

Los recursos de la tarjeta son `LUNES` (30), `MARTES` (4) y `MIERCOLES` (0). Se agregaron `JUEVES` (12), `VIERNES` (10), `SABADO` (5), `DOMINGO` (3) y `FERIADO` (0). Un barrio puede recibir como máximo dos viajes en total. La regla cuenta únicamente los despachos aceptados y serializa las solicitudes simultáneas del mismo barrio.

## Ejecutar localmente

Usa dos terminales con Node.js 22 o superior. En la primera:

```powershell
cd inventario
npm ci
npm run dev
```

En la segunda:

```powershell
cd pedidos
npm ci
npm run dev
```

En PowerShell puedes usar `npm.cmd` si `npm` está restringido. Los servicios escuchan en los puertos HTTP 3000 y 3001; gRPC escucha en 50051.

## Rutas

- `GET http://localhost:3000/health`: salud independiente del servicio interno.
- `GET http://localhost:3000/cupos/LUNES`: consulta el cupo disponible.
- `POST http://localhost:3000/despachos`: solicita viajes.
- `GET http://localhost:3000/despachos`: lista los despachos aceptados.
- `GET http://localhost:3000/reporte?n=50000`: calcula el reporte de demanda en un worker. El valor por defecto es 25 000 000 días.
- `GET http://localhost:3001/health`: salud del servicio interno.

Ejemplo de despacho:

```http
POST /despachos
Content-Type: application/json
Idempotency-Key: despacho-001

{"dia":"LUNES","cantidad":1,"barrio":"Tarqui","solicitante":"Ana"}
```

La misma clave y los mismos datos devuelven el mismo despacho con `Idempotent-Replayed: true`. Una clave usada con otros datos devuelve 422 y una clave en proceso devuelve 409. Si no se envía una clave, el servidor crea una por solicitud. Los reintentos conservan la clave y se realizan solo para errores temporales de gRPC.

El servicio interno admite `RETARDO_MS` (por defecto 0) para retrasar la reserva. El público admite `INVENTARIO_GRPC`, `TIMEOUT_MS` y `PORT`; el interno admite `PORT` y `GRPC_PORT`. El plazo por defecto es de 2000 ms por intento.

Los cupos, despachos y claves se mantienen en memoria y se reinician al detener cada servicio. Para conservarlos entre reinicios se necesitaría almacenamiento persistente.

## Contenedores

```powershell
docker compose up --build
```

Compose espera a que `cupos` esté sano antes de iniciar `despachos`; ambos tienen comprobaciones de salud. Para detenerlos, pulsa `Ctrl+C` y ejecuta `docker compose down`.

## Pruebas

Después de compilar los dos servicios, ejecuta desde la raíz:

```powershell
node tests/integracion.cjs
```

La prueba usa puertos temporales y comprueba la regla, concurrencia, idempotencia, errores, disponibilidad del servicio y el ejemplo numérico del reporte A.
