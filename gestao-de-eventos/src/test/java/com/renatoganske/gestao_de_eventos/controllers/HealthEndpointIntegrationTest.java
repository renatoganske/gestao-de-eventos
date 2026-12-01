package com.renatoganske.gestao_de_eventos.controllers;

import com.renatoganske.gestao_de_eventos.services.HealthService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.test.web.servlet.MockMvc;

import static org.mockito.Mockito.doReturn;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.head;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Issue #114: /api/health e' publico e reflete o estado do banco, sem expor detalhes. */
@SpringBootTest
@AutoConfigureMockMvc
class HealthEndpointIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @SpyBean
    private HealthService healthService;

    @Test
    void health_withoutToken_returnsUp() throws Exception {
        mockMvc.perform(get("/api/health"))
                .andExpect(status().isOk())
                .andExpect(content().json("{\"status\":\"UP\"}", true));
    }

    @Test
    void health_withDatabaseDown_returns503() throws Exception {
        doReturn(false).when(healthService).isDatabaseUp();

        mockMvc.perform(get("/api/health"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(content().json("{\"status\":\"DOWN\"}", true));
    }

    @Test
    void health_head_isAllowed() throws Exception {
        mockMvc.perform(head("/api/health")).andExpect(status().isOk());
    }

    @Test
    void health_withWriteMethod_returns401() throws Exception {
        mockMvc.perform(post("/api/health")).andExpect(status().isUnauthorized());
    }
}
