package com.renatoganske.gestao_de_eventos.services;

import org.junit.jupiter.api.Test;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.SQLException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class HealthServiceTest {

    private final DataSource dataSource = mock(DataSource.class);
    private final HealthService healthService = new HealthService(dataSource);

    @Test
    void isDatabaseUp_withValidConnection_returnsTrueAndClosesIt() throws SQLException {
        Connection connection = mock(Connection.class);
        when(dataSource.getConnection()).thenReturn(connection);
        when(connection.isValid(anyInt())).thenReturn(true);

        assertThat(healthService.isDatabaseUp()).isTrue();
        verify(connection).close();
    }

    @Test
    void isDatabaseUp_withInvalidConnection_returnsFalse() throws SQLException {
        Connection connection = mock(Connection.class);
        when(dataSource.getConnection()).thenReturn(connection);
        when(connection.isValid(anyInt())).thenReturn(false);

        assertThat(healthService.isDatabaseUp()).isFalse();
    }

    @Test
    void isDatabaseUp_whenConnectionFails_returnsFalse() throws SQLException {
        when(dataSource.getConnection()).thenThrow(new SQLException("down"));

        assertThat(healthService.isDatabaseUp()).isFalse();
    }
}
