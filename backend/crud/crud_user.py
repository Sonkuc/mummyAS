from typing import Optional, Dict, Any
from sqlalchemy import text
from sqlmodel import Session
from ..models import UserProfile, UserProfileCreate

def get_user_profile(session: Session, user_id: str) -> Optional[UserProfile]:
    """Získá profil uživatele podle jeho ID."""
    return session.get(UserProfile, user_id)

def ensure_user_profile(session: Session, profile_data: UserProfileCreate) -> UserProfile:
    """Vytvoří nový profil nebo aktualizuje existující (Upsert logika)."""
    db_profile = session.get(UserProfile, profile_data.id)
    
    if not db_profile:
        # Vytvoření úplně nového profilu
        db_profile = UserProfile(**profile_data.model_dump(exclude_none=True))
        session.add(db_profile)
    else:
        # Aktualizace stávajícího (např. emailu při novém přihlášení)
        db_profile.email = profile_data.email
        if profile_data.gender:
            db_profile.gender = profile_data.gender
        session.add(db_profile)
    
    session.commit()
    session.refresh(db_profile)
    return db_profile

def update_user_profile(session: Session, user_id: str, update_data: Dict[str, Any]) -> Optional[UserProfile]:
    """Aktualizuje vybraná pole profilu uživatele."""
    db_profile = session.get(UserProfile, user_id)
    if not db_profile:
        return None
        
    for key, value in update_data.items():
        if key != "id":  # ID je primární klíč, neměnit!
            setattr(db_profile, key, value)
            
    session.add(db_profile)
    session.commit()
    session.refresh(db_profile)
    return db_profile

def delete_user_account(session: Session, user_id: str) -> None:
    """Smaže profil, děti se všemi záznamy i přihlašovací účet v Supabase.

    Vše v jedné transakci: buď se smaže všechno, nebo nic.
    """
    db_profile = session.get(UserProfile, user_id)
    if db_profile:
        session.delete(db_profile)
        session.flush()

    # Přihlašovací účty spravuje Supabase ve schématu auth (lokální databáze ho mít nemusí).
    # Přihlášení a propojené identity se smažou s účtem díky ON DELETE CASCADE.
    if session.connection().execute(text("select to_regclass('auth.users')")).scalar():
        session.connection().execute(
            text("delete from auth.users where id = cast(:user_id as uuid)"), {"user_id": user_id}
        )

    session.commit()
