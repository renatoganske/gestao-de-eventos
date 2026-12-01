package com.renatoganske.gestao_de_eventos.controllers.impl;

import com.renatoganske.gestao_de_eventos.controllers.IHealthController;
import com.renatoganske.gestao_de_eventos.dtos.HealthDto;
import com.renatoganske.gestao_de_eventos.services.HealthService;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;

@Component
@RequiredArgsConstructor(onConstructor = @__(@Autowired))
public class HealthController implements IHealthController {

    private final HealthService healthService;

    @Override
    public ResponseEntity<HealthDto> health() {
        return healthService.isDatabaseUp()
                ? ResponseEntity.ok(new HealthDto("UP"))
                : ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(new HealthDto("DOWN"));
    }
}
