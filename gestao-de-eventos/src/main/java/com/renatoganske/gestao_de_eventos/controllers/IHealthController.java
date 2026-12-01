package com.renatoganske.gestao_de_eventos.controllers;

import com.renatoganske.gestao_de_eventos.dtos.HealthDto;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.http.ResponseEntity;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/health")
@Validated
@Tag(name = "Health Controller", description = "Public health check used by the deployment.")
public interface IHealthController {

    @Operation(summary = "Health check", description = "No authentication. 200 with status UP when the database "
            + "answers, 503 with status DOWN otherwise.")
    @GetMapping
    ResponseEntity<HealthDto> health();
}
