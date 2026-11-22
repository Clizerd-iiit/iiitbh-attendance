import { useState, useRef, useEffect } from 'react';
import {
  loadInsightFaceWithProgress,
  detectSingleFaceInsight,
  computeCentroidEmbedding,
  computeCosineSimilarity,
} from '@/lib/humanInsightFace';

export function AdminEditStudentModal({ student, onClose, onSaved }: { student: any, onClose: () => void, onSaved: () => void }) {
  const [name, setName] = useState(student.name || '');
  const [rollNo, setRollNo] = useState(student.roll_no || '');
  const [branch, setBranch] = useState(student.signup_info?.branch || student.branch || '');
  const [group, setGroup] = useState(student.signup_info?.group || student.group || '');
  const [subGroup, setSubGroup] = useState(student.signup_info?.sub_group || student.sub_group || '');
  
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<'details'|'face'|'enrollments'>('details');
  const [faceMsg, setFaceMsg] = useState('');
  
  const [enrollments, setEnrollments] = useState<any[]>([]);
  const [loadingEnrollments, setLoadingEnrollments] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  
  const [isScanning, setIsScanning] = useState(false);
  const [descriptors, setDescriptors] = useState<number[][]>([]);
  const humanRef = useRef<any>(null); // kept for type compatibility, unused after face-api migration

  useEffect(() => {
    if (mode === 'enrollments') {
      setLoadingEnrollments(true);
      fetch(`/api/admin/users/enrollments?studentId=${student.id}`)
        .then(r => r.json())
        .then(d => { setEnrollments(d.subjects || []); setLoadingEnrollments(false); });
    }
  }, [mode, student.id]);

  const saveDetails = async () => {
    setSaving(true);
    const res = await fetch('/api/admin/users', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: student.id, name, roll_no: rollNo, branch, group, sub_group: subGroup })
    });
    setSaving(false);
    if (res.ok) {
      onSaved();
      onClose();
    } else alert('Failed to save details');
  };
  
  const startCamera = async () => {
    try {
      setFaceMsg('Loading AI Biometric Engine...');
      await loadInsightFaceWithProgress((pct, stage) => {
        setFaceMsg(`${stage} (${pct}%)`);
      });
      setFaceMsg('Starting Camera...');
      const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 640 }, facingMode: 'user' } });
      setStream(s);
      if (videoRef.current) {
        videoRef.current.srcObject = s;
        videoRef.current.onloadeddata = () => setFaceMsg('');
        const playPromise = videoRef.current.play();
        if (playPromise !== undefined) {
          playPromise.catch(() => {});
        }
      }
      setTimeout(() => setFaceMsg(''), 2000); // fallback
    } catch (e) {
      setFaceMsg('Error starting camera');
    }
  };
  
  const startBurstScan = async () => {
    if (!videoRef.current) return;
    if (videoRef.current.readyState < 2 || videoRef.current.videoWidth === 0) {
      alert("Camera stream is initializing. Please wait a moment.");
      return;
    }
    setIsScanning(true);
    setFaceMsg('Scanning Face Geometry… Hold Steady');
    try {
      const captured: number[][] = [];
      const totalFrames = 5;

      for (let i = 1; i <= totalFrames; i++) {
        setFaceMsg(`Scanning Biometrics (${i}/${totalFrames})… Hold Steady`);
        await new Promise(r => setTimeout(r, 180));

        let face: any = null;
        let retry = 0;
        while (!face && retry < 4) {
          face = await detectSingleFaceInsight(videoRef.current);
          if (!face) {
            retry++;
            await new Promise(r => setTimeout(r, 100));
          }
        }

        if (face && face.embedding && face.embedding.length >= 256) {
          captured.push(Array.from(face.embedding));
        }
      }

      if (captured.length < 2) {
        alert('Face scan incomplete. Please ensure good lighting and face camera directly.');
        return;
      }

      // Filter outliers
      const primary = captured[0];
      const valid = [primary];
      for (let k = 1; k < captured.length; k++) {
        const sim = computeCosineSimilarity(primary, captured[k]);
        if (sim >= 0.65) valid.push(captured[k]);
      }

      const centroid = computeCentroidEmbedding(valid);
      setDescriptors([centroid]);
    } catch (e: any) {
      alert(e?.message || 'Error during face detection');
    } finally {
      setIsScanning(false);
      setFaceMsg('');
    }
  };
  
  const saveFace = async () => {
    setSaving(true);
    const res = await fetch('/api/teacher/students/face', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ student_id: student.id, descriptor: descriptors })
    });
    setSaving(false);
    if (res.ok) {
      alert('3D Face ID mapped successfully!');
      stopCamera();
      onSaved();
      onClose();
    } else alert('Failed to save face ID');
  };

  const resetFace = async () => {
    if(!confirm('Are you sure you want to delete this Face ID? The student will be forced to re-register on their own phone.')) return;
    setSaving(true);
    await fetch(`/api/teacher/students/face?student_id=${student.id}`, { method: 'DELETE' });
    setSaving(false);
    alert('Face ID deleted successfully! Student must re-register.');
    stopCamera();
    onSaved();
    onClose();
  };
  
  const stopCamera = () => {
    if (stream) stream.getTracks().forEach(t => t.stop());
  };

  useEffect(() => {
    return () => {
      if (stream) stream.getTracks().forEach(t => t.stop());
    };
  }, [stream]);

  const removeEnrollment = async (enrollmentId: string) => {
    if (!confirm('Remove student from this subject?')) return;
    setSaving(true);
    await fetch(`/api/admin/users/enrollments?enrollmentId=${enrollmentId}`, { method: 'DELETE' });
    setEnrollments(prev => prev.filter(e => e.enrollment_id !== enrollmentId));
    setSaving(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl w-full max-w-2xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh] mx-auto my-auto">
        <div className="flex justify-between items-center p-5 border-b bg-gray-50">
          <h2 className="text-xl font-bold text-gray-800">Manage Student: {student.name}</h2>
          <button onClick={() => { stopCamera(); onClose(); }} className="text-gray-700 hover:text-gray-900 text-2xl font-bold">&times;</button>
        </div>
        
        <div className="flex border-b bg-gray-50 overflow-x-auto shrink-0">
          <button onClick={() => { setMode('details'); stopCamera(); }} className={`flex-1 py-3 px-4 font-semibold text-sm whitespace-nowrap ${mode==='details'?'border-b-2 border-blue-600 text-blue-600':'text-gray-800 hover:bg-gray-100'}`}>Basic Details</button>
          <button onClick={() => { setMode('face'); startCamera(); }} className={`flex-1 py-3 px-4 font-semibold text-sm whitespace-nowrap ${mode==='face'?'border-b-2 border-blue-600 text-blue-600':'text-gray-800 hover:bg-gray-100'}`}>Face ID</button>
          <button onClick={() => { setMode('enrollments'); stopCamera(); }} className={`flex-1 py-3 px-4 font-semibold text-sm whitespace-nowrap ${mode==='enrollments'?'border-b-2 border-blue-600 text-blue-600':'text-gray-800 hover:bg-gray-100'}`}>Subjects & Teachers</button>
        </div>

        <div className="p-6 overflow-y-auto">
          {mode === 'details' ? (
            <div className="space-y-4">
              <div><label className="block text-sm font-semibold text-gray-800 mb-1">Name</label>
                <input value={name} onChange={e=>setName(e.target.value)} className="w-full border border-gray-300 rounded-xl px-3 py-2 text-gray-900 bg-white focus:outline-none focus:border-blue-500"/></div>
              <div><label className="block text-sm font-semibold text-gray-800 mb-1">Roll No</label>
                <input value={rollNo} onChange={e=>setRollNo(e.target.value)} className="w-full border border-gray-300 rounded-xl px-3 py-2 text-gray-900 bg-white focus:outline-none focus:border-blue-500"/></div>
              <div className="grid grid-cols-3 gap-2">
                <div><label className="block text-sm font-semibold text-gray-800 mb-1">Branch</label>
                  <select value={branch} onChange={e=>{setBranch(e.target.value); setGroup(''); setSubGroup('');}} className="w-full border border-gray-300 rounded-xl px-3 py-2 bg-white text-gray-900 focus:outline-none focus:border-blue-500">
                    <option value="">Select</option>
                    <option value="CSE">CSE</option>
                    <option value="ECE">ECE</option>
                    <option value="MAE">MAE</option>
                    <option value="MNC">MNC</option>
                  </select></div>
                <div><label className="block text-sm font-semibold text-gray-800 mb-1">Group</label>
                  {branch !== 'CSE' ? (
                    <div className="w-full border border-dashed border-gray-300 rounded-xl px-3 py-2 bg-gray-50 text-gray-500 text-xs font-semibold flex items-center justify-between">
                      <span>None</span>
                    </div>
                  ) : (
                    <select value={group} onChange={e=>{setGroup(e.target.value); setSubGroup('');}} className="w-full border border-gray-300 rounded-xl px-3 py-2 bg-white text-gray-900 focus:outline-none focus:border-blue-500">
                      <option value="">Select</option>
                      <option value="G1">G1</option>
                      <option value="G2">G2</option>
                    </select>
                  )}
                </div>
                <div><label className="block text-sm font-semibold text-gray-800 mb-1">Sub Group</label>
                  {branch !== 'CSE' || !group ? (
                    <div className="w-full border border-dashed border-gray-300 rounded-xl px-3 py-2 bg-gray-50 text-gray-500 text-xs font-semibold flex items-center justify-between">
                      <span>None</span>
                    </div>
                  ) : (
                    <select value={subGroup} onChange={e=>setSubGroup(e.target.value)} className="w-full border border-gray-300 rounded-xl px-3 py-2 bg-white text-gray-900 focus:outline-none focus:border-blue-500">
                      <option value="">Select</option>
                      <option value={`${group}A`}>{group}A</option>
                      <option value={`${group}B`}>{group}B</option>
                    </select>
                  )}
                </div>
              </div>
              <div className="pt-4">
                <button onClick={saveDetails} disabled={saving} className="w-full py-3 bg-blue-600 text-white rounded-xl font-semibold hover:bg-blue-700 transition disabled:opacity-70">{saving?'Saving...':'Save Details'}</button>
              </div>
            </div>
          ) : mode === 'face' ? (
            <div className="text-center">
              <div className="flex justify-between mb-4">
                <h3 className="font-bold text-gray-800">Neural Face ID</h3>
                <button onClick={resetFace} disabled={saving} className="text-sm font-bold text-red-600 hover:text-red-800">Reset & Delete</button>
              </div>
              
              <div className="relative w-full max-w-sm mx-auto aspect-square bg-gray-200 rounded-2xl overflow-hidden mb-4 flex items-center justify-center border-4 border-blue-100">
                {faceMsg && <div className="absolute inset-0 bg-black/80 backdrop-blur-sm text-white flex items-center justify-center p-4 z-10 font-bold">{faceMsg}</div>}
                <video ref={videoRef} autoPlay className="w-full h-full object-cover transform scale-x-[-1]" muted playsInline />
                
                {/* 3D Target Overlay Guide */}
                <div className="absolute inset-0 z-0 pointer-events-none flex items-center justify-center">
                  <div className="w-48 h-64 border-2 border-dashed border-white/50 rounded-full"></div>
                </div>
              </div>
              
              {descriptors.length === 0 ? (
                <div>
                  <p className="text-sm text-gray-600 mb-3">Align face in the oval and click below to run high-speed biometric scan.</p>
                  <button onClick={startBurstScan} disabled={isScanning || !!faceMsg} className="w-full py-3 bg-blue-600 text-white rounded-xl font-bold hover:bg-blue-700 transition">⚡ Start 1-Second Face Scan</button>
                </div>
              ) : (
                <div>
                  <h3 className="text-lg font-bold text-green-600 mb-4">✅ Biometric Template Ready</h3>
                  <button onClick={saveFace} disabled={saving} className="w-full py-3 bg-green-600 text-white rounded-xl font-bold hover:bg-green-700 transition">{saving?'Saving...':'Save Face ID'}</button>
                  <button onClick={() => setDescriptors([])} className="w-full py-3 mt-2 bg-gray-100 text-gray-800 rounded-xl font-medium">Retake Scan</button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {loadingEnrollments ? (
                <div className="text-center py-8 text-gray-700">Loading subjects...</div>
              ) : enrollments.length === 0 ? (
                <div className="text-center py-8 text-gray-700">Student is not enrolled in any subjects.</div>
              ) : (
                enrollments.map(e => (
                  <div key={e.enrollment_id} className="bg-gray-50 border p-4 rounded-xl flex items-center justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-gray-800 text-lg truncate">{e.subject_code} - {e.subject_name}</div>
                      <div className="text-sm text-gray-700 mt-1 truncate">Teachers: <span className="font-medium text-gray-800">{e.teachers}</span></div>
                    </div>
                    <button 
                      onClick={() => removeEnrollment(e.enrollment_id)}
                      disabled={saving}
                      className="shrink-0 bg-red-100 text-red-600 hover:bg-red-200 px-3 py-1.5 rounded-lg text-sm font-bold transition">
                      Remove
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
