float key = dot(nFront, normalize(vec3(-0.65, 0.52, 0.29)));
vec3 glassCol = mix(vec3(0.002,0.037,0.128), vec3(0.047,0.49,0.87), clamp(0.14 + 0.38*key + 0.67*fresnel, 0.0, 1.0));
float spec = pow(max(0.0, dot(nFront, normalize(vec3(-0.48, 0.52, 0.70)))), 14.0) * sphereMask;
vec3 col = glassCol + vec3(0.30, 0.78, 1.0) * spec * 0.59 + vec3(0.82, 0.97, 1.0) * pow(spec, 4.0) * 0.46;
float bodyA = sphereMask * mix(0.92, 0.98, fresnel);
col += vec3(0.13, 0.52, 0.92) * smoothstep(-0.35, 0.95, -nFront.y) * fresnel;
col = mix(col, vec3(0.16, 0.58, 0.92), gridBack * 0.18);
col = mix(col, vec3(0.44, 0.92, 1.00), clamp(gridFront * 0.89, 0.0, 1.0));
