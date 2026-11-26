# Network Automation Web App (Cisco Focus)

**เอกสารโปรเจกต์: เว็บแอปสำหรับ config อุปกรณ์เครือข่าย Cisco (อุปกรณ์จริงและ EVE-NG Lab) ผ่าน SSH และ Console พร้อมผู้ช่วย AI (Gemini API)**  
ผู้จัดทำ: New · สภาพแวดล้อม: อุปกรณ์ Cisco จริง (Router/Switch) และจำลองทดสอบบน EVE-NG

## 1. ภาพรวมโปรเจกต์

เว็บแอปสำหรับบริหารจัดการและตั้งค่าอุปกรณ์เครือข่ายจากหน้าเว็บเดียว โดย **เน้นอุปกรณ์แบรนด์ Cisco (Cisco IOS / IOS-XE) บนเครื่องจริงเป็นหลัก** และรองรับการจำลองทดสอบบน EVE-NG รองรับการเชื่อมต่อทั้ง SSH และสาย Console เสริมด้วย **Gemini API** สำหรับช่วยร่างคำสั่ง CLI / Jinja2 template และตรวจสอบจุดเสี่ยงเฉพาะของ Cisco ก่อนนำไปใช้งานจริง เน้น workflow ที่ปลอดภัย คือเห็นคำสั่งและผลต่างก่อน push, มี AI ช่วยตรวจทาน, สำรอง config อัตโนมัติ และย้อนกลับได้เมื่อเกิดปัญหา

## 2. วัตถุประสงค์

- ลดความผิดพลาดจากการพิมพ์ CLI บนอุปกรณ์ Cisco จริง (เช่น พิมพ์ผิดโหมด หรือเผลอเขียนทับค่าเดิมบนพอร์ตสำคัญ) ด้วย template และระบบตรวจสอบก่อน apply
- ใช้ Gemini API ช่วยร่างคำสั่งตามรุ่น IOS/IOS-XE และช่วยเตือนความเสี่ยงก่อนสั่ง push ลงเครื่องจริง
- มีระบบสำรอง config และกลไก rollback ที่รองรับธรรมชาติของ Cisco IOS (ซึ่งคำสั่งมีผลทันทีเมื่อกดรัน)
- เก็บประวัติการเปลี่ยนแปลงครบถ้วน (ใคร ทำอะไร เมื่อไหร่ บนอุปกรณ์ไหน)
- ทดสอบบน EVE-NG แล้วนำชุด template และ workflow เดียวกันไปใช้กับ Router/Switch Cisco เครื่องจริงได้ทันที

## 3. ขอบเขตงาน

**อยู่ในขอบเขต**

- Inventory อุปกรณ์ทั้งเครื่องจริงและใน Lab (ชื่อ, IP/Port/COM Port, รุ่น OS เช่น `cisco_ios` / `cisco_xe`, วิธีเชื่อมต่อ, Username/Password และ **Enable Secret**)
- รันคำสั่ง `show` มาตรฐานของ Cisco และดูผลบนเว็บ
- Push config จาก Jinja2 template พร้อม preview ชุดคำสั่งและ diff ก่อนรันจริง
- **AI Assistant (Gemini API)** ช่วยร่าง Cisco CLI / Jinja2 template, วิเคราะห์ความเสี่ยงก่อน push และช่วยอ่านผล `show` / post-check
- Backup (`running-config` / `startup-config`), Rollback และ Pre/Post check ก่อนสั่ง `write memory`
- Job history, audit log และระบบ Login พร้อมสิทธิ์ 3 ระดับ (viewer, operator, admin)

**นอกขอบเขต (เฟสถัดไป)**

- ให้ AI สั่งรันหรือแก้ config ลงอุปกรณ์จริงเองอัตโนมัติโดยไม่มีคนกดยืนยัน
- รองรับ multi-vendor เต็มรูปแบบนอกเหนือจาก Cisco (เช่น Juniper, Aruba, FortiGate จะขยายในอนาคต)
- Web terminal แบบโต้ตอบเต็มรูปแบบ, Multi-tenant และการเชื่อมกับ NetBox

## 4. สถาปัตยกรรม

- **เส้นทางสั่งงานหลัก (Execution Path):**  
  ผู้ใช้เปิดเว็บ → Backend API (FastAPI) → Job queue / Worker → Connection layer (Netmiko) → อุปกรณ์ Cisco จริง หรือโหนดใน EVE-NG
- **เส้นทางผู้ช่วย AI (AI Assist & Audit Path):**  
  Backend API (FastAPI) → Cisco Config Sanitizer (ตัดข้อมูลลับ) → Gemini API (`google-genai`, ตั้งค่า `store=False`) → ส่งร่างคำสั่งหรือผลประเมินความเสี่ยงกลับหน้าเว็บให้ผู้ใช้ยืนยันก่อนเข้าคิวทำงาน

| ส่วน | เทคโนโลยี |
| --- | --- |
| Backend | FastAPI (Python) |
| AI / LLM | Gemini API (`google-genai` SDK เช่น `gemini-4-hydrogen` + Structured Outputs) |
| Device connection | Netmiko (`cisco_ios`, `cisco_xe`, `cisco_ios_serial`, `cisco_ios_telnet`) |
| Background jobs | Worker Queue / Celery หรือ RQ + Redis |
| Database | SQLite (เริ่มต้น) → PostgreSQL |
| Template | Jinja2 |
| Frontend | Server-Rendered HTML5 / Modern NetOps UI (English) |
| Diff | difflib / unidiff |

## 5. แผนการพัฒนา

| เฟส | งาน | ผลลัพธ์ |
| --- | --- | --- |
| 1 | Inventory + เชื่อมต่อ Cisco (SSH / Serial Console / Telnet) + รัน `show` | เชื่อมต่อและดึงข้อมูลได้ทั้งเครื่องจริงและ Lab |
| 2 | Jinja2 Template + preview diff + backup + config push | ส่ง config ลงอุปกรณ์ Cisco ได้อย่างเป็นระบบ |
| 3 | Cisco Rollback (`configure replace` / Revert Timer) + pre/post check + `write memory` + audit log | Workflow ความปลอดภัยบนเครื่องจริงครบสมบูรณ์ |
| 4 | Gemini API (ร่าง Cisco config/template + ตรวจความเสี่ยงก่อน push) + Cisco Config Sanitizer | มีผู้ช่วย AI ช่วยลดความผิดพลาดก่อนลงเครื่องจริง |
| 5 | RBAC + ปรับปรุง UX สำหรับหน้างานจริง | พร้อมใช้งานแบ่งตามระดับสิทธิ์ |
