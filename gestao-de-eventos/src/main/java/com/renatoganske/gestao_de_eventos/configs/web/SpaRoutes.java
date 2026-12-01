package com.renatoganske.gestao_de_eventos.configs.web;

/**
 * Caminhos publicos da SPA (ADR-0031). A lista e' explicita de proposito: o que nao
 * estiver aqui continua exigindo autenticacao.
 */
public final class SpaRoutes {

    /**
     * Rotas do React Router ({@code frontend/src/App.tsx}), exceto "/", que o Spring
     * ja' atende como welcome page. Rota nova no front precisa entrar aqui.
     */
    public static final String[] PAGES = {
            "/login",
            "/eventos", "/eventos/novo", "/eventos/{id}", "/eventos/{id}/editar",
            "/hds", "/clientes", "/locais", "/profissionais"
    };

    /** Arquivos gerados pelo build do Vite. */
    public static final String[] FILES = {
            "/", "/index.html", "/assets/**", "/favicon.svg", "/icons.svg"
    };

    private SpaRoutes() {
    }
}
