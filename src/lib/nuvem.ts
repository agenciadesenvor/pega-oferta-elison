import crypto from "node:crypto";

/**
 * O sistema foi feito para rodar no computador da pessoa. Quando ele roda
 * exposto na internet (Vercel, ou PEGA_OFERTA_NUVEM=1 numa VPS), as rotas do
 * painel passam a exigir login e os atalhos de uso local deixam de valer.
 */
export function emNuvem(): boolean {
  return process.env.VERCEL === "1" || process.env.PEGA_OFERTA_NUVEM === "1";
}

function iguais(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * Chamadas internas (servico do WhatsApp, coletor e piloto do scripts/tudo.mjs)
 * mandam o cabecalho x-pega-interno. Com PEGA_INTERNO_SEGREDO configurado, ele
 * precisa bater com o segredo. Sem segredo, o valor "1" so vale fora da nuvem.
 */
export function chamadaInternaValida(valor: string | null): boolean {
  if (!valor) return false;
  const segredo = (process.env.PEGA_INTERNO_SEGREDO || "").trim();
  if (segredo) return iguais(valor, segredo);
  return !emNuvem() && valor === "1";
}

/** Valor que os servicos locais mandam no cabecalho x-pega-interno. */
export function cabecalhoInterno(): string {
  return (process.env.PEGA_INTERNO_SEGREDO || "").trim() || "1";
}
