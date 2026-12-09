import { pool } from "../database/pool.js";
import { isCalendarDate } from "../../shared/business-date.mjs";
import { fail } from "./records.js";

const equipmentActivities = `
  UNION ALL
  SELECT 'equipment-' || a.id,'equipment',e.name,a.status,
         a.assigned_date,coalesce(a.actual_return_date,a.expected_return_date)+1,
         a.booking_id,e.asset_code
  FROM equipment_assignments a JOIN equipment e ON e.id=a.equipment_id
  WHERE a.status IN ('Active','Returned') AND a.assigned_date<$2
    AND coalesce(a.actual_return_date,a.expected_return_date)>=$1
  UNION ALL
  SELECT 'maintenance-' || m.id || '-' || dates.kind,'maintenance',e.name,dates.label,
         dates.day,dates.day+1,NULL,e.asset_code
  FROM equipment_maintenance m JOIN equipment e ON e.id=m.equipment_id
  CROSS JOIN LATERAL (VALUES
    ('service',m.service_date,m.status),
    ('next',nullif(m.next_service_date,m.service_date),'Next service')
  ) dates(kind,day,label)
  WHERE dates.day >= $1 AND dates.day < $2`;

export async function calendarEvents(start, end, role) {
  if (!isCalendarDate(start) || !isCalendarDate(end) || start >= end
      || Date.parse(end) - Date.parse(start) > 62 * 86_400_000)
    throw fail("Select a valid calendar range of up to 62 days");

  const { rows } = await pool.query(
    `WITH scheduled_bookings AS (
       SELECT b.id,b.event_date,b.status,b.location,c.name AS customer,e.name AS event_type
       FROM bookings b JOIN customers c ON c.id=b.customer_id
       JOIN event_types e ON e.id=b.event_type_id
       WHERE b.event_date >= $1::date AND b.event_date < $2::date
     ), activities(id,category,title,status,start_date,end_date,booking_id,detail) AS (
       SELECT 'booking-' || b.id,
              CASE b.status WHEN 'cancelled' THEN 'cancelled' WHEN 'completed' THEN 'completed' ELSE 'bookings' END,
              b.customer,b.status,b.event_date,b.event_date+1,b.id,b.event_type
       FROM scheduled_bookings b
       UNION ALL
       SELECT 'staff-' || b.id || '-' || s.id,'staff',s.name,b.status,
              b.event_date,b.event_date+1,b.id,b.customer
       FROM scheduled_bookings b JOIN booking_staff bs ON bs.booking_id=b.id
       JOIN staff s ON s.id=bs.staff_id WHERE b.status<>'cancelled'
       UNION ALL
       SELECT 'album-' || a.id,'albums',c.name,a.status,
              coalesce(a.actual_delivery,a.expected_delivery),
              coalesce(a.actual_delivery,a.expected_delivery)+1,b.id,a.album_type
       FROM albums a JOIN bookings b ON b.id=a.booking_id JOIN customers c ON c.id=b.customer_id
       WHERE coalesce(a.actual_delivery,a.expected_delivery)>=$1
         AND coalesce(a.actual_delivery,a.expected_delivery)<$2
         AND (b.status<>'cancelled' OR a.actual_delivery IS NOT NULL)
       ${role === "admin" ? equipmentActivities : ""}
     )
     SELECT a.id,a.category,a.title,a.status,a.start_date::text AS start,
            a.end_date::text AS end,a.booking_id,a.detail,b.location
     FROM activities a
     LEFT JOIN scheduled_bookings b ON b.id=a.booking_id AND a.category IN ('bookings','completed','cancelled')
     ORDER BY a.start_date,a.category,a.id`,
    [start, end],
  );
  return rows;
}
