"""Validate parsed customer deployment profiles. Requires Helm 3+ and PyYAML."""
import os
from pathlib import Path
import subprocess
import unittest

import yaml


ROOT = Path(__file__).resolve().parents[2]
CHART = ROOT / "helm/edk-enterprise"
COMMAND = "identity.directory.resolve-external-login"
AUDIENCE = "enterprise-tenant-as"


class IdentityOwnerDeploymentTest(unittest.TestCase):
    def assert_platform_configuration(self, config):
        client = config["server"]["service-identity"]
        directory = config["transport"]["routing"]["modules"]["identity"]["services"]["directory"]
        self.assertEqual(set(directory["commands"]), {"[" + COMMAND + "]"})
        route = directory["commands"]["[" + COMMAND + "]"]
        self.assertEqual((route["target"], route["transport"], route["serviceTokenAudience"]), ("SERVER", "GRPC", AUDIENCE))
        self.assertIs(route["preferServiceTokenOverSessionBearer"], True)
        registration = config["tenant"]["registration"]["internal-clients"]["additional"]["platform"]
        sts = config["oauth2"]["servers"]["platform"]["internal-clients"]
        for item in (client, registration, sts["platform"]):
            self.assertEqual(item["client-id"], "platform-service")
        self.assertEqual(client["active-as-client-role"], "platform")
        self.assertIs(client["tenant-bound-client-id"], True)
        self.assertEqual(client["client-secret"], "${env:EDK_INTERNAL_CLIENT_SECRET_PLATFORM}")
        self.assertEqual(client["client-secret"], sts["platform"]["client-secret"])
        for audiences in (client["allowed-audiences"], registration["allowed-audiences"], sts["platform"]["allowed-access-token-audiences"]):
            self.assertIn(AUDIENCE, audiences.split(","))
        # Tenant KMS resolves no external logins, so its client never asks the identity owner.
        self.assertNotIn(AUDIENCE, sts["kms"]["allowed-access-token-audiences"].split(","))
        self.assertEqual(sts["kms"]["client-id"], "kms-service")
        self.assertIn(AUDIENCE, sts["blob"]["allowed-access-token-audiences"].split(","))

    def assert_blob_configuration(self, config, endpoint, platform_endpoint):
        client = config["server"]["service-identity"]
        self.assertEqual(client["client-id"], "blob-service")
        self.assertIn(AUDIENCE, client["allowed-audiences"].split(","))
        self.assertIn("enterprise-platform", client["allowed-audiences"].split(","))
        custody_service = config["transport"]["routing"]["modules"]["[authorization-server]"]["services"]["[workload-key-custody]"]
        self.assertEqual(set(custody_service), {"commands"})
        self.assertEqual(set(custody_service["commands"]), {"[authorization-server.workload-key-custody.get]"})
        custody = custody_service["commands"]["[authorization-server.workload-key-custody.get]"]
        self.assertEqual((custody["target"], custody["transport"], custody["serviceTokenAudience"], custody["endpoint"]),
                         ("SERVER", "GRPC", "enterprise-platform", platform_endpoint))
        self.assertIs(custody["preferServiceTokenOverSessionBearer"], True)
        directory = config["transport"]["routing"]["modules"]["identity"]["services"]["directory"]
        self.assertEqual(set(directory["commands"]), {"[" + COMMAND + "]"})
        route = directory["commands"]["[" + COMMAND + "]"]
        self.assertEqual((route["target"], route["transport"], route["serviceTokenAudience"], route["endpoint"]),
                         ("SERVER", "GRPC", AUDIENCE, endpoint))
        self.assertIs(route["preferServiceTokenOverSessionBearer"], True)

    def assert_tenant_as_configuration(self, config, roles):
        self.assertEqual(set(config["transport"]["served-commands"].split(",")), {COMMAND, "invitation.service.*"})
        trust = config["security"]["workload-trust-policy"]
        for role in roles:
            self.assertIn("service-" + role, trust["trusted_service_ids"])
            self.assertEqual(trust["service_client_bindings"][f"[service-{role}]"], role + "-service")

    def assert_tenant_kms_configuration(self, config):
        client = config["server"]["service-identity"]
        self.assertNotIn(AUDIENCE, client["allowed-audiences"].split(","))
        self.assert_no_identity_lookup(config)

    def assert_no_identity_lookup(self, config):
        # Tenant KMS, the issuer and the verifier accept only local issuers, so they resolve no external login.
        self.assertNotIn("identity", config["transport"]["routing"].get("modules") or {})

    def test_compose_profiles(self):
        for profile in ("config", "federation-publication-pdp"):
            with self.subTest(profile=profile):
                self.assert_platform_configuration(yaml.safe_load((ROOT / "compose" / profile / "platform.application.yml").read_text()))
        self.assert_tenant_as_configuration(yaml.safe_load((ROOT / "compose/config/tenant-as.application.yml").read_text()), ["platform", "workflow", "portal", "blob"])
        self.assert_tenant_kms_configuration(yaml.safe_load((ROOT / "compose/config/tenant-kms.application.yml").read_text()))
        for service in ("issuer", "verifier"):
            with self.subTest(service=service):
                self.assert_no_identity_lookup(yaml.safe_load((ROOT / "compose/config" / f"{service}.application.yml").read_text()))
        self.assert_blob_configuration(yaml.safe_load((ROOT / "compose/config/blob.application.yml").read_text()),
                                       "grpc://enterprise-tenant-as:9090", "grpc://enterprise-platform:9090")

    def test_rendered_helm_deployment(self):
        settings = [
            "services.blob.enabled=true", "services.did.enabled=true",
            "services.issuer.enabled=true", "services.verifier.enabled=true",
            "integrations.workflow.enabled=true", "integrations.workflow.serviceName=workflow",
            "integrations.portal.enabled=true", "integrations.portal.serviceName=portal",
            "federationSessionEncryption.existingSecret=probe-federation",
            "secretManagement.internalResolution.allowedServiceActors={tenant-as-service,kms-service,blob-service,did-service,issuer-service,verifier-service}",
        ]
        for role in ("platform", "tenant-as", "tenant-kms", "blob", "did", "issuer", "verifier"):
            settings.append(f"secretAuthority.existingSecrets.{role}=probe-{role}")
        args = ["helm", "template", "rollout", str(CHART), "-f", str(CHART / "examples/customer-site.yaml"), "--set-string", "global.imageTag=1.0.0"]
        for setting in settings:
            args.extend(["--set", setting])
        rendered = subprocess.check_output(args, text=True, creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
        objects = [doc for doc in yaml.safe_load_all(rendered) if doc]
        configs = {doc["metadata"]["name"]: yaml.safe_load(doc["data"]["application.yml"])
                   for doc in objects if doc["kind"] == "ConfigMap" and "application.yml" in doc["data"]}
        platform_config = configs["rollout-edk-enterprise-platform-db-override"]
        self.assert_platform_configuration(platform_config)
        self.assertIn("vocabulary-sources", platform_config["blob"]["stores"])
        modules = platform_config["transport"]["routing"]["modules"]
        for module, services in (("lifecycle", ("execution", "form")),
                                 ("workflow", ("execution", "[form-operation]", "[human-task]", "forms"))):
            self.assertEqual(modules[module]["serviceTokenAudience"], "enterprise-workflow")
            for service in services:
                self.assertEqual(modules[module]["services"][service]["userSessionBearer"], "DELEGATE")
        self.assertTrue(modules["workflow"]["services"]["attestation"]["preferServiceTokenOverSessionBearer"])
        self.assert_tenant_as_configuration(configs["rollout-edk-enterprise-tenant-as-config"], ["platform", "workflow", "portal", "blob"])
        self.assert_tenant_kms_configuration(configs["rollout-edk-enterprise-tenant-kms-config"])
        for service in ("issuer", "verifier"):
            self.assert_no_identity_lookup(configs[f"rollout-edk-enterprise-{service}-config"])
        deployments = [doc for doc in objects if doc["kind"] == "Deployment" and doc["metadata"]["name"].endswith("-platform")]
        credentials = [item["valueFrom"]["secretKeyRef"]["key"] for doc in deployments
                       for container in doc["spec"]["template"]["spec"]["containers"] for item in container.get("env", [])
                       if item["name"] == "EDK_INTERNAL_CLIENT_SECRET_PLATFORM"]
        self.assertEqual(credentials, ["platform-service-client-secret"])
        owner_service = next(doc for doc in objects if doc["kind"] == "Service" and doc["metadata"]["name"].endswith("-tenant-as"))
        owner_port = next(entry["port"] for entry in owner_service["spec"]["ports"] if entry["name"] == "grpc")
        route = configs["rollout-edk-enterprise-platform-db-override"]["transport"]["routing"]["modules"]["identity"]["services"]["directory"]["commands"]["[" + COMMAND + "]"]
        self.assertEqual(route["endpoint"], f"grpc://{owner_service['metadata']['name']}:{owner_port}")
        platform = next(doc for doc in objects if doc["kind"] == "Service" and doc["metadata"]["name"].endswith("-platform"))
        platform_port = next(entry["port"] for entry in platform["spec"]["ports"] if entry["name"] == "grpc")
        self.assert_blob_configuration(configs["rollout-edk-enterprise-blob-config"], route["endpoint"],
                                       f"grpc://{platform['metadata']['name']}:{platform_port}")
        owner = next(doc for doc in objects if doc["kind"] == "Deployment" and doc["metadata"]["name"] == owner_service["metadata"]["name"])
        env = {item["name"]: item.get("value") for container in owner["spec"]["template"]["spec"]["containers"] for item in container.get("env", [])}
        self.assertEqual((env["GRPC_ENABLED"], env["GRPC_AUTH_MODE"]), ("true", "service-jwt"))


if __name__ == "__main__":
    unittest.main()
