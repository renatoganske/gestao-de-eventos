package com.renatoganske.gestao_de_eventos.configs.web;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.ViewControllerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * Abrir ou atualizar uma rota do React chega ao servidor como GET de um caminho que
 * nao existe em disco; devolve o index.html para o React Router resolver (ADR-0031).
 */
@Configuration
public class SpaWebConfig implements WebMvcConfigurer {

    @Override
    public void addViewControllers(ViewControllerRegistry registry) {
        for (String page : SpaRoutes.PAGES) {
            registry.addViewController(page).setViewName("forward:/index.html");
        }
    }
}
