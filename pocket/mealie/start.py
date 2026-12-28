#!/opt/mealie/bin/python3
"""Starts Mealie, and gives people who join through OIDC a household of their own.

Mealie uses DEFAULT_HOUSEHOLD both for the owner's account, made on the first start, and for every
account OIDC creates later. Sharing it would show new people the owner's meal plans and shopping
lists, so later accounts go into NEW_USER_HOUSEHOLD instead.
"""

import os
import sys


def ensure_household(name: str) -> None:
    from mealie.core.config import get_app_settings
    from mealie.db.db_setup import session_context
    from mealie.repos.all_repositories import get_repositories
    from mealie.schema.household.household import HouseholdCreate
    from mealie.services.household_services.household_service import HouseholdService

    group_name = get_app_settings().DEFAULT_GROUP
    with session_context() as session:
        group = get_repositories(session, group_id=None, household_id=None).groups.get_by_name(group_name)
        if group is None:
            raise LookupError(f'group "{group_name}" does not exist')
        repos = get_repositories(session, group_id=group.id, household_id=None)
        if repos.households.get_by_name(name) is None:
            HouseholdService.create_household(repos, HouseholdCreate(name=name))
            print(f'[pocket] Created the "{name}" household for new people', flush=True)


def prepare() -> None:
    from mealie.db.init_db import main as init_db

    # Creates the owner in DEFAULT_HOUSEHOLD if this is the first start. If this fails, stop here:
    # carrying on could put the owner in the wrong household.
    init_db()

    household = os.environ.get("NEW_USER_HOUSEHOLD", "").strip()
    if not household:
        return
    try:
        ensure_household(household)
    except Exception as error:
        print(f'[pocket] Could not create the "{household}" household: {error}', file=sys.stderr, flush=True)
    # Set even if that failed. Mealie then refuses new OIDC accounts, rather than letting them
    # into the owner's household.
    if os.environ.get("OIDC_AUTH_ENABLED", "").strip().lower() == "true":
        os.environ["DEFAULT_HOUSEHOLD"] = household


if __name__ == "__main__":
    prepare()
    # A fresh process, because Mealie reads its settings once.
    os.execv(sys.executable, [sys.executable, "-c", "import sys; from mealie.main import main; sys.exit(main())"])
