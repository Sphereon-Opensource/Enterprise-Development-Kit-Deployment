package sphereon.authz

import rego.v1

default allow = false

# Preserve each existing exact role rule. No wildcard translation is introduced.
allow if {
    required := data.federation_publication_policy.role_rules[input.action.name]
    role := input.principal.attributes.roles[_]
    role == required[_]
}

# Trust-source and LoTE permissions use typed requests built from a validated tenant session.
allow if {
    input.principal.type in {"USER", "WORKLOAD"}
    role := input.principal.attributes.roles[_]
    role in {"tenant-admin", "platform-admin"}
    input.resource.type == data.federation_publication_policy.trust_admin_resources[input.action.name]
    valid_trust_scope
    input.principal.attributes.tenant_id == input.context.tenantId
}

# The in-process refresh dispatcher is the only caller that uses this principal type.
allow if {
    input.action.name == "trust.sources.refresh"
    input.principal.type == "Principal"
    input.principal.id == data.federation_publication_policy.trust_source_refresh_worker_id
    input.resource.type == "TrustSourceDomain"
    valid_trust_scope
}

valid_trust_scope if {
    is_string(input.context.tenantId)
    trim_space(input.context.tenantId) != ""
    is_string(input.resource.id)
    trim_space(input.resource.id) != ""
}


# East-west calls from the enterprise satellites. Each command is admitted only for the
# satellite workload clients listed for it in service_rules. The principal is the
# satellite's own client id, or that id bound to the session tenant (`<client>:<tenant>`).
allow if {
    input.principal.type == "workload"
    input.context.session_principal_type in {"service", "workload"}
    workload_client_id in data.federation_publication_policy.service_rules[input.action.name]
}

workload_client_id := input.principal.id if {
    is_string(input.principal.id)
    indexof(input.principal.id, ":") == -1
}

workload_client_id := parts[0] if {
    is_string(input.principal.id)
    parts := split(input.principal.id, ":")
    count(parts) == 2
    is_string(input.context.tenantId)
    parts[1] == input.context.tenantId
}

# Normal AuthZen/OPA decision for the process-owned SERVICE dispatcher only.
# PolicyRequestNormalizer has replaced the typed resource identity with command
# identity, retaining the actual typed tenant and bounded batch in attributes.
allow if {
    input.action.name == "oidfed.entity-publication-work.run"
    input.action.module == "oidfed"
    input.action.service == "entity-publication-work"
    input.action.command == "run"
    input.principal.type == "user"
    input.principal.id == data.federation_publication_policy.worker_id
    input.context.session_principal_type == "service"
    is_string(input.context.tenantId)
    trim_space(input.context.tenantId) != ""
    input.principal.attributes.tenant_id == input.context.tenantId
    input.resource.type == "command"
    input.resource.id == input.action.name
    input.resource.attributes.module == "oidfed"
    input.resource.attributes.service == "entity-publication-work"
    input.resource.attributes.command == "run"
    input.resource.attributes.tenant_id == input.context.tenantId
    is_number(input.resource.attributes.batch_limit)
    floor(input.resource.attributes.batch_limit) == input.resource.attributes.batch_limit
    input.resource.attributes.batch_limit >= 1
    input.resource.attributes.batch_limit <= 32
}

# The command pipeline's pre-execution hook evaluates every selected operation before the command
# runs, with only the command identity as resource (no typed arguments are available there). Admit
# exactly the process-owned SERVICE dispatcher for its own session tenant at that stage. The command's
# own required authorization then evaluates the typed tenant and bounded batch with the rule above.
allow if {
    input.action.name == "oidfed.entity-publication-work.run"
    input.action.module == "oidfed"
    input.action.service == "entity-publication-work"
    input.action.command == "run"
    input.principal.type == "user"
    input.principal.id == data.federation_publication_policy.worker_id
    input.context.session_principal_type == "service"
    is_string(input.context.tenantId)
    trim_space(input.context.tenantId) != ""
    input.principal.attributes.tenant_id == input.context.tenantId
    input.resource.type == "command"
    input.resource.id == input.action.name
    input.resource.attributes.module == "oidfed"
    input.resource.attributes.service == "entity-publication-work"
    input.resource.attributes.command == "run"
    not input.resource.attributes.tenant_id
    not input.resource.attributes.batch_limit
}

# Hosted client credential comparison stays at the secret authority. Admit only the
# tenant-AS bootstrap workload in its own tenant. The receiver rechecks attestation and binding.
allow if {
  lower(input.principal.type) == "workload"
  input.context.session_principal_type == "workload"
  is_string(input.context.tenantId)
  not input.context.tenantId in {"", "platform", "<anonymous>", "anonymous", "default"}
  input.principal.attributes.tenant_id == input.context.tenantId
  hosted_oauth_authority_tenant_as_actor
  input.resource.type == "command"
  input.action.name == "secret.oauth-client.verify-at-authority"
  input.resource.id == input.action.name
}


hosted_oauth_authority_tenant_as_actor if {
  input.principal.id == "tenant-as-service"
}

hosted_oauth_authority_tenant_as_actor if {
  input.principal.id == sprintf("tenant-as-service:%s", [input.context.tenantId])
}
