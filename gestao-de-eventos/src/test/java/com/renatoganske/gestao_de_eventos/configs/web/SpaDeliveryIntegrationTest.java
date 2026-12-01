package com.renatoganske.gestao_de_eventos.configs.web;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.web.servlet.MockMvc;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.head;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.forwardedUrl;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** GDE-69 / ADR-0031: a SPA e' entregue sem login; todo o resto segue protegido. */
@SpringBootTest
@AutoConfigureMockMvc
class SpaDeliveryIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @ParameterizedTest
    @ValueSource(strings = {"/index.html", "/assets/app.js", "/favicon.svg"})
    void staticFile_withoutToken_isServed(String path) throws Exception {
        mockMvc.perform(get(path)).andExpect(status().isOk());
    }

    @Test
    void root_withoutToken_servesIndex() throws Exception {
        mockMvc.perform(get("/"))
                .andExpect(status().isOk())
                .andExpect(forwardedUrl("index.html"));
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "/login", "/eventos", "/eventos/novo",
            "/eventos/3f0c1c1e-0000-4000-8000-000000000000",
            "/eventos/3f0c1c1e-0000-4000-8000-000000000000/editar",
            "/hds", "/clientes", "/locais", "/profissionais"
    })
    void spaRoute_withoutToken_forwardsToIndex(String path) throws Exception {
        mockMvc.perform(get(path))
                .andExpect(status().isOk())
                .andExpect(forwardedUrl("/index.html"));
    }

    @Test
    void spaRoute_head_isAllowed() throws Exception {
        mockMvc.perform(head("/login")).andExpect(status().isOk());
    }

    @Test
    void missingAsset_returns404() throws Exception {
        mockMvc.perform(get("/assets/nao-existe.js")).andExpect(status().isNotFound());
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "/api/events", "/api/customers", "/api/hds", "/api/auth/login",
            "/qualquer-coisa", "/actuator/env", "/eventos/a/b/c"
    })
    void anythingOutsideTheSpa_withoutToken_returns401(String path) throws Exception {
        mockMvc.perform(get(path))
                .andExpect(status().isUnauthorized())
                .andExpect(content().string(org.hamcrest.Matchers.containsString("Authentication required")));
    }

    @ParameterizedTest
    @ValueSource(strings = {"/", "/eventos", "/index.html"})
    void spaPaths_withWriteMethod_returns401(String path) throws Exception {
        mockMvc.perform(post(path)).andExpect(status().isUnauthorized());
    }

    /** Rota nova no React sem entrada em SpaRoutes daria 401 ao atualizar a pagina. */
    @Test
    void everyReactRoute_isListedInSpaRoutes() throws IOException {
        String app = Files.readString(Path.of("..", "frontend", "src", "App.tsx"));
        List<String> reactRoutes = Pattern.compile("path=\"([^\"]+)\"").matcher(app).results()
                .map(match -> match.group(1).replaceAll(":([A-Za-z]+)", "{$1}"))
                .filter(route -> !route.equals("/"))
                .toList();

        assertThat(reactRoutes).isNotEmpty();
        assertThat(SpaRoutes.PAGES).containsExactlyInAnyOrderElementsOf(reactRoutes);
    }
}
