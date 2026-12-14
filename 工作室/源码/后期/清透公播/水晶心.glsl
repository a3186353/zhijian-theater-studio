vec3 vn = normalize(vNormalV);
float edgeLight = pow(max(0., dot(vn, normalize(vec3(.46,-.68,.40)))), 8.);
float planar = exp(-pow(abs(vLocalPos.x*.087 + vLocalPos.y*.038 + .66 + .16*sin(2.6*uTime))*6., 2.));
col = col*vec3(1.14,.85,.93) + vec3(.81,.18,.38)*edgeLight + vec3(.82,.44,.59)*planar*.52;
float pearl = pow(max(0.,dot(vn, normalize(vec3(-.43+sin(uTime*2.)*.09,.64,.72)))), 26.);
col += vec3(1.,.80,.95)*pearl*.93;
float alpha = uOpacity * (.52 + .48*fresnel + .34*pearl + .19*planar) * scan;
