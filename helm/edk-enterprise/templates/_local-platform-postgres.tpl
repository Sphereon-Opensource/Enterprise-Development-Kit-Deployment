{{/* Single-node developer clusters without a policy-enforcing CNI.
     Postgres shares only the platform pod's loopback and has no Service.
     The operator supplies a separate dedicated PVC and trusted init script. */}}
{{- define "edk-enterprise.localPlatformPostgres" -}}
{{- $db := .Values.database.platform -}}
{{- $sm := .Values.database.secretManagement -}}
- name: platform-postgres
  restartPolicy: Always
  image: postgres:16.16-alpine
  imagePullPolicy: {{ .Values.global.imagePullPolicy }}
  args: ["postgres", "-c", "listen_addresses=127.0.0.1", "-c", "max_connections=250"]
  securityContext:
    allowPrivilegeEscalation: false
    readOnlyRootFilesystem: true
    runAsNonRoot: true
    runAsUser: 70
    runAsGroup: 70
    capabilities:
      drop: ["ALL"]
  resources:
    requests: {cpu: 100m, memory: 128Mi}
    limits: {cpu: "2", memory: 1Gi}
  env:
    - {name: PGDATA, value: /var/lib/postgresql/data/pgdata}
    - {name: EDK_POSTGRES_SCOPE, value: platform}
    - {name: POSTGRES_DB, value: {{ $db.name | quote }}}
    - name: POSTGRES_USER
      valueFrom:
        secretKeyRef: {name: {{ $db.existingSecret | quote }}, key: {{ $db.usernameKey | quote }}}
    - name: POSTGRES_PASSWORD
      valueFrom:
        secretKeyRef: {name: {{ $db.existingSecret | quote }}, key: {{ $db.passwordKey | quote }}}
    - name: SECRET_MANAGEMENT_ADMIN_DB_PASSWORD
      valueFrom:
        secretKeyRef: {name: {{ $sm.existingSecret | quote }}, key: {{ $sm.adminPasswordKey | quote }}}
    - name: SECRET_MANAGEMENT_PLATFORM_SERVING_DB_PASSWORD
      valueFrom:
        secretKeyRef: {name: {{ $sm.existingSecret | quote }}, key: {{ $sm.platformServingPasswordKey | quote }}}
    - name: SECRET_MANAGEMENT_PLATFORM_RUNTIME_DB_PASSWORD
      valueFrom:
        secretKeyRef: {name: {{ $sm.existingSecret | quote }}, key: {{ $sm.platformRuntimePasswordKey | quote }}}
  startupProbe:
    exec:
      command: ["sh", "-ec", "test -f $PGDATA/.edk-secret-management-roles-ready && pg_isready -h 127.0.0.1 -U \"$POSTGRES_USER\" -d \"$POSTGRES_DB\""]
    periodSeconds: 2
    failureThreshold: 90
  volumeMounts:
    - {name: local-platform-pg-data, mountPath: /var/lib/postgresql/data}
    - {name: local-platform-pg-run, mountPath: /var/run/postgresql}
    - {name: local-platform-pg-init, mountPath: /docker-entrypoint-initdb.d, readOnly: true}
{{- end -}}

{{- define "edk-enterprise.localPlatformPostgresVolumes" -}}
{{- $local := .Values.database.localPlatformPostgres -}}
- name: local-platform-pg-data
  persistentVolumeClaim:
    claimName: {{ required "localPlatformPostgres.existingClaim is required" $local.existingClaim | quote }}
- name: local-platform-pg-run
  emptyDir: {}
- name: local-platform-pg-init
  configMap:
    name: {{ required "localPlatformPostgres.initConfigMap is required" $local.initConfigMap | quote }}
    defaultMode: 365 # 0555
    items:
      - {key: 10-secret-management-roles.sh, path: 10-secret-management-roles.sh}
{{- end -}}
