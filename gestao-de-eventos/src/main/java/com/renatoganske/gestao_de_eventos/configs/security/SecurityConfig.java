package com.renatoganske.gestao_de_eventos.configs.security;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.renatoganske.gestao_de_eventos.configs.web.SpaRoutes;
import com.renatoganske.gestao_de_eventos.dtos.ApiErrorDto;
import lombok.RequiredArgsConstructor;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.ProviderManager;
import org.springframework.security.authentication.dao.DaoAuthenticationProvider;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;

@Configuration
@RequiredArgsConstructor
public class SecurityConfig {

    private static final String[] SWAGGER_PATHS = {
            "/swagger-ui.html", "/swagger-ui/**", "/api-docs", "/api-docs/**"
    };

    private final JwtAuthenticationFilter jwtAuthenticationFilter;
    private final AppUserDetailsService appUserDetailsService;
    private final ObjectMapper objectMapper;
    private final Environment environment;

    @Bean
    public PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder();
    }

    @Bean
    public AuthenticationManager authenticationManager(PasswordEncoder passwordEncoder) {
        DaoAuthenticationProvider provider = new DaoAuthenticationProvider();
        provider.setUserDetailsService(appUserDetailsService);
        provider.setPasswordEncoder(passwordEncoder);
        return new ProviderManager(provider);
    }

    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http) throws Exception {
        http
                .csrf(AbstractHttpConfigurer::disable)
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(auth -> {
                    auth.requestMatchers(HttpMethod.POST, "/api/auth/login").permitAll();
                    // Verificacao de saude do deploy (ADR-0032): so' leitura, so' UP/DOWN.
                    auth.requestMatchers(HttpMethod.GET, "/api/health").permitAll();
                    auth.requestMatchers(HttpMethod.HEAD, "/api/health").permitAll();
                    // ADR-0017: Swagger UI/api-docs travados em producao (nao vazar a
                    // forma da API sem autenticacao), mas liberados fora de prod --
                    // senao nao da pra sequer abrir a pagina para usar o botao
                    // "Authorize" e colar o token.
                    if (environment.matchesProfiles("!prod")) {
                        auth.requestMatchers(SWAGGER_PATHS).permitAll();
                    }
                    // ADR-0031: a tela (arquivos e rotas da SPA) e' publica, so' para
                    // leitura; os dados continuam atras de /api/**, autenticado.
                    auth.requestMatchers(HttpMethod.GET, SpaRoutes.FILES).permitAll();
                    auth.requestMatchers(HttpMethod.GET, SpaRoutes.PAGES).permitAll();
                    auth.requestMatchers(HttpMethod.HEAD, SpaRoutes.FILES).permitAll();
                    auth.requestMatchers(HttpMethod.HEAD, SpaRoutes.PAGES).permitAll();
                    auth.anyRequest().authenticated();
                })
                .exceptionHandling(exception -> exception.authenticationEntryPoint((request, response, authException) -> {
                    response.setStatus(HttpStatus.UNAUTHORIZED.value());
                    response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                    ApiErrorDto body = new ApiErrorDto(HttpStatus.UNAUTHORIZED.value(), "Authentication required");
                    response.getWriter().write(objectMapper.writeValueAsString(body));
                }))
                .addFilterBefore(jwtAuthenticationFilter, UsernamePasswordAuthenticationFilter.class);

        return http.build();
    }
}
