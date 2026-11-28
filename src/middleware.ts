import { NextResponse, type NextRequest } from "next/server";
import { NOME_COOKIE_SESSAO, usuarioDaSessao } from "@/lib/auth";
import { chamadaInternaValida, emNuvem } from "@/lib/nuvem";

/**
 * Na nuvem, toda rota /api exige login, menos as que precisam ficar abertas:
 * - /api/auth: entrar e sair (criar conta e bloqueado na propria rota);
 * - /api/v1/*: API dos agentes, protegida por token na propria rota;
 * - /api/cupons/:id/reportar: botao "cupom expirou" da vitrine publica.
 * Chamadas internas com o segredo certo (PEGA_INTERNO_SEGREDO) tambem passam.
 * No computador da pessoa nada muda.
 */
const ABERTAS = [/^\/api\/auth\/?$/, /^\/api\/v1\//, /^\/api\/cupons\/[^/]+\/reportar\/?$/];

export async function middleware(req: NextRequest) {
  if (!emNuvem()) return NextResponse.next();
  const rota = req.nextUrl.pathname;
  if (ABERTAS.some((r) => r.test(rota))) return NextResponse.next();
  if (chamadaInternaValida(req.headers.get("x-pega-interno"))) return NextResponse.next();
  if (await usuarioDaSessao(req.cookies.get(NOME_COOKIE_SESSAO)?.value)) return NextResponse.next();
  return NextResponse.json({ erro: "Faça login para continuar." }, { status: 401 });
}

export const config = {
  matcher: ["/api/:path*"],
  runtime: "nodejs",
};
