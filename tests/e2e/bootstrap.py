import os
import shutil
import sys
from datetime import date
from pathlib import Path

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = REPOSITORY_ROOT / "backend"
ARTIFACT_ROOT = (BACKEND_ROOT / ".e2e").resolve()


def reset_artifacts() -> None:
    if ARTIFACT_ROOT.parent != BACKEND_ROOT.resolve():
        raise RuntimeError("Refusing to clean E2E artifacts outside backend directory.")
    shutil.rmtree(ARTIFACT_ROOT, ignore_errors=True)
    (ARTIFACT_ROOT / "mail").mkdir(parents=True)


def bootstrap() -> None:
    reset_artifacts()
    sys.path.insert(0, str(BACKEND_ROOT))
    os.environ["DJANGO_SETTINGS_MODULE"] = "config.settings.e2e"

    import django

    django.setup()

    from django.core.management import call_command

    from apps.accounts.models import Company, CompanyMembership, ManagerAssignment, User
    from apps.work_logs.models import BaseLocation

    call_command("migrate", interactive=False, verbosity=0)
    company = Company.objects.create(
        name="E2E Company",
        slug="e2e-company",
        email_domain="example.com",
    )
    user = User.objects.create_user(
        email="e2e.employee@example.com",
        first_name="E2E",
        last_name="Employee",
    )
    employee = CompanyMembership.objects.create(
        company=company,
        is_active=True,
        role=CompanyMembership.Role.EMPLOYEE,
        user=user,
    )
    manager_user = User.objects.create_user(
        email="e2e.manager@example.com",
        first_name="E2E",
        last_name="Manager",
    )
    manager = CompanyMembership.objects.create(
        company=company,
        is_active=True,
        role=CompanyMembership.Role.MANAGER,
        user=manager_user,
    )
    # Signs in with a Vietnamese device; kept apart so other journeys stay in English.
    CompanyMembership.objects.create(
        company=company,
        is_active=True,
        role=CompanyMembership.Role.EMPLOYEE,
        user=User.objects.create_user(
            email="e2e.vietnamese@example.com",
            first_name="E2E",
            last_name="Vietnamese",
        ),
    )
    # The manager journey starts without an assignment; HR creates it in the browser.
    for email, first_name, last_name, role in (
        ("e2e.hr@example.com", "E2E", "HR", CompanyMembership.Role.HR_ADMIN),
        ("e2e.unassigned@example.com", "Nguyễn", "Đặng", CompanyMembership.Role.EMPLOYEE),
    ):
        CompanyMembership.objects.create(
            company=company,
            is_active=True,
            role=role,
            user=User.objects.create_user(email=email, first_name=first_name, last_name=last_name),
        )
    ManagerAssignment.objects.create(
        employee=employee,
        manager=manager,
        effective_from=date(2026, 7, 29),
    )
    # Seating journey. Separate people, so that other journeys keep their own state.
    BaseLocation.objects.create(company=company, name="E2E Office", code="e2e-office")
    for email, first_name, role in (
        ("e2e.seat-hr@example.com", "Hana", CompanyMembership.Role.HR_ADMIN),
        ("e2e.seat-one@example.com", "Ann", CompanyMembership.Role.EMPLOYEE),
        ("e2e.seat-two@example.com", "Bob", CompanyMembership.Role.EMPLOYEE),
    ):
        CompanyMembership.objects.create(
            company=company,
            role=role,
            user=User.objects.create_user(email=email, first_name=first_name, last_name="Seat"),
        )

    # endorsements.spec.ts has its own people, so the other journeys keep an empty queue.
    tagger, _, approver = (
        CompanyMembership.objects.create(
            company=company,
            role=role,
            user=User.objects.create_user(
                email=f"e2e.{first_name.lower()}@example.com",
                first_name=first_name,
                last_name=last_name,
            ),
        )
        for first_name, last_name, role in (
            ("Tara", "Tagger", CompanyMembership.Role.EMPLOYEE),
            ("Cora", "Colleague", CompanyMembership.Role.EMPLOYEE),
            ("Mona", "Approver", CompanyMembership.Role.MANAGER),
        )
    )
    ManagerAssignment.objects.create(
        employee=tagger,
        manager=approver,
        effective_from=date(2026, 7, 29),
    )

    # The evidence journey has its own people, so its claims stay out of the other specs' queues.
    evidence = {}
    for name, role in (
        ("photographer", CompanyMembership.Role.EMPLOYEE),
        ("evidence-manager", CompanyMembership.Role.MANAGER),
        ("evidence-colleague", CompanyMembership.Role.EMPLOYEE),
    ):
        evidence[name] = CompanyMembership.objects.create(
            company=company,
            role=role,
            user=User.objects.create_user(email=f"e2e.{name}@example.com"),
        )
    ManagerAssignment.objects.create(
        employee=evidence["photographer"],
        manager=evidence["evidence-manager"],
        effective_from=date(2026, 7, 29),
    )


if __name__ == "__main__":
    bootstrap()
