"""
OpenAI Assistant for appointment queries
Connects to database to retrieve appointment information
"""

from openai import OpenAI
import os
from datetime import datetime
from database import SessionLocal
import models
import json


class AppointmentAssistant:
    def __init__(self, api_key: str):
        """Initialize OpenAI client with provided API key"""
        self.client = OpenAI(api_key=api_key)
        self.model = "gpt-4"
        
    def get_user_appointments(self, name: str, dateofbirth: str) -> dict:
        """
        Retrieve user appointments from database
        
        Args:
            name: User's name
            dateofbirth: User's date of birth (YYYY-MM-DD format)
            
        Returns:
            Dictionary with user info and appointments
        """
        db = SessionLocal()
        try:
            # Parse dateofbirth string to date object
            from datetime import datetime as dt
            dob = dt.strptime(dateofbirth, "%Y-%m-%d").date()
            
            # Query user
            user = db.query(models.User).filter(
                models.User.name.ilike(name),
                models.User.dateofbirth == dob
            ).first()
            
            if not user:
                return {
                    "found": False,
                    "message": f"No user found with name '{name}' and date of birth '{dateofbirth}'"
                }
            
            # Query appointments for this user
            appointments = db.query(models.Appointment).filter(
                models.Appointment.user_id == user.id
            ).all()
            
            appointment_list = []
            for appt in appointments:
                appointment_list.append({
                    "id": appt.id,
                    "date": str(appt.appointment_date),
                    "time": str(appt.appointment_time),
                    "purpose": appt.purpose,
                    "status": appt.status
                })
            
            return {
                "found": True,
                "user_id": user.id,
                "name": user.name,
                "dateofbirth": str(user.dateofbirth),
                "appointments": appointment_list,
                "total_appointments": len(appointment_list)
            }
        finally:
            db.close()
    
    def process_user_query(self, user_message: str, conversation_history: list = None, user_identity: dict | None = None) -> dict:
        """
        Process user query using OpenAI Assistant
        First asks for name and DOB, then queries database for appointments
        
        Args:
            user_message: User's message
            conversation_history: List of previous messages in conversation
            
        Returns:
            Dictionary with assistant response and appointment data
        """
        if conversation_history is None:
            conversation_history = []
        
        # Add user message to history
        conversation_history.append({"role": "user", "content": user_message})

        # If frontend provided explicit identity, perform DB lookup and return appointment data
        if user_identity and isinstance(user_identity, dict):
            name = user_identity.get("name")
            dob = user_identity.get("dateofbirth") or user_identity.get("dob")
            if name and dob:
                try:
                    appointment_data = self.get_user_appointments(name, dob)
                    if appointment_data.get("found"):
                        appointments_text = self._format_appointments(appointment_data)
                        resp = f"Here are the appointments I found for {appointment_data['name']}:\n\n{appointments_text}"
                        return {
                            "success": True,
                            "response": resp,
                            "user_data": appointment_data,
                            "conversation_history": conversation_history,
                        }
                    else:
                        return {
                            "success": True,
                            "response": f"No user found with name '{name}' and DOB '{dob}'.",
                            "user_data": appointment_data,
                            "conversation_history": conversation_history,
                        }
                except Exception as e:
                    return {"success": False, "response": f"Error looking up appointments: {e}", "user_data": None, "conversation_history": conversation_history}

        # Attempt to extract name + DOB directly from the user's message (e.g., "Vamsi and 2006-06-02")
        import re
        date_match = re.search(r"\d{4}-\d{2}-\d{2}", user_message)
        extracted_name = None
        extracted_dob = None
        if date_match:
            extracted_dob = date_match.group()
            # Try to find a name near the date in the message
            # Look for patterns like "Name and YYYY-MM-DD" or words immediately before the date
            before = user_message[: date_match.start()]
            # remove common fillers
            before = re.sub(r"(my name is|i am|i'm|name:)\s*", "", before, flags=re.I)
            # take last 3 words from before as candidate
            parts = re.findall(r"[A-Za-z]+", before)
            if parts:
                candidate = " ".join(parts[-3:])
                extracted_name = candidate.strip()

            # if extracted_name seems empty, try simple split by 'and'
            if not extracted_name:
                m = re.search(r"([A-Za-z]{2,})\s*(?:and|,)\s*\d{4}-\d{2}-\d{2}", user_message, flags=re.I)
                if m:
                    extracted_name = m.group(1)

        # If we found a DOB but no name, check conversation history for a name
        if extracted_dob and not extracted_name:
            full_text = " ".join([msg.get("content", "") for msg in conversation_history if msg.get("role") == "user"])
            # Look for capitalized words or common name patterns (e.g., "Vamsi", "vamsi", "I am Vamsi")
            # First try capitalized names
            name_candidates = re.findall(r"\b([A-Z][a-z]{2,})\b", full_text)
            if not name_candidates:
                # If no capitalized names, look for words after "i am ", "name " etc.
                name_match = re.search(r"(?:i am|my name is|name[:\s]+)([a-z]+)", full_text, re.I)
                if name_match:
                    name_candidates = [name_match.group(1).capitalize()]
            if name_candidates:
                extracted_name = name_candidates[0]  # take first candidate

        if extracted_name and extracted_dob:
            try:
                appointment_data = self.get_user_appointments(extracted_name, extracted_dob)
                if appointment_data.get("found"):
                    appointments_text = self._format_appointments(appointment_data)
                    resp = f"Here are the appointments I found for {appointment_data['name']}:\n\n{appointments_text}"
                    return {
                        "success": True,
                        "response": resp,
                        "user_data": appointment_data,
                        "conversation_history": conversation_history,
                    }
                else:
                    return {
                        "success": True,
                        "response": f"No user found with name '{extracted_name}' and DOB '{extracted_dob}'.",
                        "user_data": appointment_data,
                        "conversation_history": conversation_history,
                    }
            except Exception as e:
                return {"success": False, "response": f"Error looking up appointments: {e}", "user_data": None, "conversation_history": conversation_history}

        # If user explicitly asked for appointment info but we don't have extracted identity,
        # let the model handle it naturally based on the system prompt
        # (The model will ask for missing name or DOB as needed)
        
        # System prompt for the assistant
        # Allow asking for name + DOB when user explicitly requests appointment details
        system_prompt = """You are a helpful healthcare appointment assistant.
When a user asks for their appointment details:
1. If they provide name and DOB (YYYY-MM-DD), retrieve and display their appointments.
2. If they provide only a name, ask for their DOB in YYYY-MM-DD format.
3. If they provide only a DOB, ask for their name.
4. Do NOT ask for personal details unless the user explicitly requests appointment information.
5. Do NOT perform database lookups or provide appointment information for general questions.
Be friendly and professional. Keep responses concise."""
        
        # Call OpenAI API to generate assistant reply.
        # NOTE: Per configuration, assistant will NOT query or return database appointment data.
        response = self.client.chat.completions.create(
            model=self.model,
            messages=[{"role": "system", "content": system_prompt}] + conversation_history,
            temperature=0.7,
            max_tokens=500
        )

        assistant_message = response.choices[0].message.content

        # Return assistant message only; do not perform DB lookups or include appointment data
        return {
            "success": True,
            "response": assistant_message,
            "user_data": None,
            "conversation_history": conversation_history
        }
    
    def _extract_user_info(self, conversation_history: list) -> dict:
        """
        Extract name and DOB from conversation history
        Simple extraction to find patterns like dates and names
        """
        info = {"name": None, "dob": None}
        
        # Look through conversation for name and date patterns
        full_text = " ".join([msg.get("content", "") for msg in conversation_history])
        
        # Try to extract date (YYYY-MM-DD format)
        import re
        date_match = re.search(r'\d{4}-\d{2}-\d{2}', full_text)
        if date_match:
            info["dob"] = date_match.group()
        
        # Extract name from user messages (simple heuristic)
        user_messages = [msg for msg in conversation_history if msg["role"] == "user"]
        if user_messages:
            last_user_msg = user_messages[-1]["content"]
            # Look for capitalized words that might be names
            words = last_user_msg.split()
            for word in words:
                if len(word) > 2 and word[0].isupper() and word.isalpha():
                    info["name"] = word
                    break
        
        return info
    
    def _format_appointments(self, user_data: dict) -> str:
        """Format appointment data into readable text"""
        if not user_data.get("found"):
            return f"❌ {user_data.get('message', 'Could not find user')}"
        
        text = f"\n✅ Found {user_data['total_appointments']} appointment(s) for {user_data['name']}:\n"
        
        if user_data["total_appointments"] == 0:
            text += "No appointments found."
        else:
            for i, appt in enumerate(user_data["appointments"], 1):
                text += f"\n{i}. Appointment ID: {appt['id']}\n"
                text += f"   Date: {appt['date']}\n"
                text += f"   Time: {appt['time']}\n"
                text += f"   Purpose: {appt['purpose']}\n"
                text += f"   Status: {appt['status']}\n"
        
        return text


def create_assistant(api_key: str = None) -> AppointmentAssistant:
    """
    Factory function to create assistant instance
    Uses OPENAI_API_KEY env variable if api_key not provided
    """
    if api_key is None:
        api_key = os.getenv("OPENAI_API_KEY")
        if not api_key:
            raise ValueError("API key not provided and OPENAI_API_KEY env variable not set")
    
    return AppointmentAssistant(api_key)
