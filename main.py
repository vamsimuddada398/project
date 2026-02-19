from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pathlib import Path
from sqlalchemy.orm import Session
from sqlalchemy import func
from database import SessionLocal, engine
import models, schemas
import os
from assistant import create_assistant
from pydantic import BaseModel

models.Base.metadata.create_all(bind=engine)

app = FastAPI(
    title="Healthcare Dashboard API",
    description="API for managing users and appointments",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# ✅ REGISTER
@app.post("/register")
def register_user(user: schemas.UserCreate, db: Session = Depends(get_db)):

    # prevent duplicates
    existing = db.query(models.User).filter(
        func.lower(models.User.name) == user.name.lower(),
        models.User.dateofbirth == user.dateofbirth
    ).first()

    if existing:
        return {
            "status": "existing",
            "user_id": existing.id,
            "name": existing.name,
            "dateofbirth": str(existing.dateofbirth)
        }

    db_user = models.User(**user.model_dump())
    db.add(db_user)
    db.commit()
    db.refresh(db_user)

    return {
        "status": "success",
        "user_id": db_user.id,
        "name": db_user.name,
        "dateofbirth": str(db_user.dateofbirth)
    }


# ✅ BOOK APPOINTMENT
@app.post("/book")
def book_appointment(appointment: schemas.AppointmentCreate, db: Session = Depends(get_db)):

    user = db.query(models.User).filter(models.User.id == appointment.user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    db_appointment = models.Appointment(**appointment.model_dump())
    db.add(db_appointment)
    db.commit()
    db.refresh(db_appointment)

    return {
        "status": "success",
        "appointment_id": db_appointment.id,
        "appointment_date": str(db_appointment.appointment_date),
        "appointment_time": str(db_appointment.appointment_time),
        "purpose": db_appointment.purpose,
        "appointment_status": db_appointment.status
    }


# ✅ CHECK STATUS
@app.get("/status/{appointment_id}")
def check_status(appointment_id: int, db: Session = Depends(get_db)):

    appointment = db.query(models.Appointment).filter(
        models.Appointment.id == appointment_id
    ).first()

    if not appointment:
        raise HTTPException(status_code=404, detail="Appointment not found")

    return {
        "status": "success",
        "appointment_id": appointment.id,
        "appointment_date": str(appointment.appointment_date),
        "appointment_time": str(appointment.appointment_time),
        "purpose": appointment.purpose,
        "appointment_status": appointment.status
    }


# ✅ CANCEL
@app.put("/cancel/{appointment_id}")
def cancel_appointment(appointment_id: int, db: Session = Depends(get_db)):

    appointment = db.query(models.Appointment).filter(
        models.Appointment.id == appointment_id
    ).first()

    if not appointment:
        raise HTTPException(status_code=404, detail="Appointment not found")

    appointment.status = "CANCELLED"
    db.commit()

    return {
        "status": "success",
        "message": "Appointment cancelled successfully"
    }


@app.get("/stats", response_model=schemas.DashboardStats)
def get_dashboard_stats(db: Session = Depends(get_db)):
    total_users = db.query(func.count(models.User.id)).scalar() or 0
    total_appointments = db.query(func.count(models.Appointment.id)).scalar() or 0
    booked = db.query(func.count(models.Appointment.id)).filter(
        models.Appointment.status == "BOOKED"
    ).scalar() or 0
    cancelled = db.query(func.count(models.Appointment.id)).filter(
        models.Appointment.status == "CANCELLED"
    ).scalar() or 0
    return schemas.DashboardStats(
        total_users=total_users,
        total_appointments=total_appointments,
        booked=booked,
        cancelled=cancelled,
    )


@app.get("/users", response_model=list[schemas.UserResponse])
def list_users(db: Session = Depends(get_db)):
    users = db.query(models.User).all()
    return users


@app.get("/users/{user_id}", response_model=schemas.UserWithAppointments)
def get_user(user_id: int, db: Session = Depends(get_db)):
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    appointments = db.query(models.Appointment).filter(
        models.Appointment.user_id == user_id
    ).order_by(models.Appointment.appointment_date.desc()).all()
    return schemas.UserWithAppointments(
        id=user.id,
        name=user.name,
        dateofbirth=user.dateofbirth,
        appointments=[schemas.AppointmentResponse.model_validate(a) for a in appointments],
    )


@app.get("/appointments", response_model=list[schemas.AppointmentWithUser])
def list_appointments(status: str | None = None, db: Session = Depends(get_db)):
    q = (
        db.query(models.Appointment, models.User.name)
        .join(models.User, models.Appointment.user_id == models.User.id)
        .order_by(models.Appointment.appointment_date.desc())
    )
    if status and status.lower() != "all":
        q = q.filter(models.Appointment.status == status.upper())
    rows = q.all()
    return [
        schemas.AppointmentWithUser(
            id=a.id,
            user_id=a.user_id,
            appointment_date=a.appointment_date,
            appointment_time=a.appointment_time,
            purpose=a.purpose,
            status=a.status,
            user_name=name or "",
        )
        for a, name in rows
    ]


# Assistant API Routes
class ChatMessage(BaseModel):
    message: str
    api_key: str = None
    conversation_history: list = None
    user_identity: dict | None = None


@app.post("/assistant/chat")
def chat_with_assistant(chat: ChatMessage):
    """
    Chat endpoint for appointment assistant
    Takes user message and optional API key
    Returns assistant response with appointment data if found
    """
    try:
        api_key = chat.api_key or os.getenv("OPENAI_API_KEY")
        if not api_key:
            raise HTTPException(
                status_code=400,
                detail="API key not provided and OPENAI_API_KEY env variable not set"
            )
        
        assistant = create_assistant(api_key)
        result = assistant.process_user_query(
            chat.message,
            chat.conversation_history or [],
            chat.user_identity,
        )
        
        return {
            "success": True,
            "response": result["response"],
            "user_data": result.get("user_data"),
            "conversation_history": result.get("conversation_history", [])
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# Serve frontend (must be last - API routes take precedence)
FRONTEND_DIR = Path(__file__).parent / "frontend"
if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")

