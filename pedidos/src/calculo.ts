export interface Recurso { id: string; cupo: number }

export function crearAleatorio(nombreSistema: string): () => number {
  let s = 2166136261;
  for (const c of nombreSistema) {
    s ^= c.codePointAt(0)!;
    s = Math.imul(s, 16777619);
  }
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function calcularDemanda(nombreSistema: string, n: number, recursos: Recurso[]) {
  const r = crearAleatorio(nombreSistema);
  const resultados = recursos.map(({ id }) => ({ id, solicitadas: 0, atendidas: 0, rechazadas: 0, diasSobredemanda: 0 }));
  for (let dia = 0; dia < n; dia++) {
    for (let indice = 0; indice < recursos.length; indice++) {
      const k = Math.floor(r() * 8);
      let demanda = 0;
      for (let solicitud = 0; solicitud < k; solicitud++) {
        demanda += 1 + Math.floor(r() * 6);
      }
      const cupo = recursos[indice].cupo;
      const atendidas = Math.min(demanda, cupo);
      resultados[indice].solicitadas += demanda;
      resultados[indice].atendidas += atendidas;
      resultados[indice].rechazadas += demanda - atendidas;
      if (demanda > cupo) resultados[indice].diasSobredemanda++;
    }
  }
  return { registros: n, recursos: resultados };
}
